// Project SMILE: QR code attendance. Paste this whole file into Code.gs.
// Built from project-smile/ by `npm run build`. Don't edit this file: edit project-smile/src and build again.

// ===== Config.gs =====

/**
 * Project SMILE: QR code attendance.
 *
 * Everything lives in the Google Sheet this script is attached to:
 *   Settings     programme name, manager emails, rules for checking the list
 *   Classes      which centre has a class on which day
 *   People       everyone with a card (ID, name, role, phone, centres)
 *   Import       where the admin pastes an existing list
 *   Check these  pasted rows that look like duplicates or mistakes, with the reason
 *   Log          one row per check-in (written by the scanner page)
 *   Dashboard    last week's numbers and who hasn't been seen lately
 *   <centre>     one tab per centre: names down the side, class dates across the top
 *
 * Security model (read before changing anything):
 *   - The scanner page is a web app that runs as the sheet's owner, so anyone
 *     with its address could call any public server function. That is why every
 *     helper ends in "_" (private), the scanner functions (api*) check the
 *     scanner key, and every menu or dialog function calls requireAdmin_().
 */

const SMILE = {
  VERSION: '1.0.0',
  ID_PREFIX: 'SM',
  ID_DIGITS: 4,
  TABS: {
    SETTINGS: 'Settings',
    CLASSES: 'Classes',
    PEOPLE: 'People',
    IMPORT: 'Import',
    REVIEW: 'Check these',
    LOG: 'Log',
    DASHBOARD: 'Dashboard',
  },
  HEADERS: {
    PEOPLE: ['ID', 'Name', 'Role', 'Phone', 'Centres', 'Status', 'Added on', 'Notes'],
    IMPORT: ['Name', 'Role', 'Phone', 'Centres', 'Notes'],
    REVIEW: ['Add anyway?', 'Why it was set aside', 'Name', 'Role', 'Phone', 'Centres', 'Notes', 'Set aside on'],
    LOG: ['Time', 'Date', 'Centre', 'ID', 'Name', 'Role', 'How', 'Device', 'Status', 'Scan ref', 'Received', 'Note'],
    CLASSES: ['Centre', 'Day', 'Active', 'Notes'],
    SETTINGS: ['Setting', 'Value', 'What it does'],
  },
  ROLES: ['Teacher', 'Volunteer', 'Senior'],
  STATUS: { ACTIVE: 'Active', INACTIVE: 'Inactive' },
  LOG_STATUS: { IN: 'In', UNDONE: 'Undone' },
  HOW: ['Scanner', 'Camera', 'Photo', 'Manual', 'Typed'],
  DAYS: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  MONTHS: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  THIS_MONTH: 'This month',
  DEMO_MARK: 'Made-up test data',
  // How far from the server's clock a scan's own time may be before we use the
  // server's time instead (a phone with the wrong date, say).
  MAX_SCAN_AGE_DAYS: 14,
  MAX_SCAN_AHEAD_MINUTES: 10,
  MAX_OPS_PER_SYNC: 200,
};

/** The pilot's classes. Admins can change them in the Classes tab. */
const DEFAULT_CLASSES = [
  ['Kolam CC', 'Monday', 'Yes', ''],
  ['PGP Hall', 'Wednesday', 'Yes', ''],
  ['PGP Hall', 'Thursday', 'Yes', ''],
  ['Marsiling Temple', 'Wednesday', 'Yes', ''],
  ['Mariamman Temple', 'Friday', 'Yes', ''],
];

/**
 * Settings tab rows: [label, default, help]. A default of null is filled in
 * at setup time (the manager email defaults to whoever runs setup).
 */
const SETTINGS_ROWS = [
  ['Programme name', 'Project SMILE', 'Shown on the scanner page, the cards and the Monday email.'],
  ['Manager emails', null, 'Who gets the Monday email. Separate several addresses with commas.'],
  ['Monday email hour', 8, 'Hour of the day (0 to 23, Singapore time) the Monday email goes out. After changing it, run Project SMILE > Set up or repair.'],
  ['Not seen after (weeks)', 3, 'People not seen for this many weeks are listed in the email and on the Dashboard.'],
  ['Show names on cards', 'Yes', 'Yes prints the name under the QR code. The code itself only ever holds the ID.'],
  ['Phone digits', 8, 'How many digits a phone number should have, without the country code.'],
  ['Phone country code', 65, 'Country code to remove from numbers like +65 9123 4567.'],
  ['Scanner web app address', '', 'The scanner web app\'s address, ending in /exec. Project SMILE > Get the scanner link fills this in when you paste the address there.'],
  ['Standalone scanner address', '', 'Optional. Where the standalone scanner page is hosted, if you use it (see README).'],
];

// ===== Util.gs =====

/* Small helpers shared by the rest of the script. Nothing here touches the
 * sheet except the table helpers at the bottom. */

// ---------------------------------------------------------------- dates

/** Today's date as 'yyyy-MM-dd' in the script's time zone. */
function todayKey_(now) {
  return Utilities.formatDate(now || new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
}

/**
 * Turns a cell value into a 'yyyy-MM-dd' key, or '' if it isn't a date.
 * Accepts Date objects (Sheets turns typed dates into these), 'yyyy-mm-dd'
 * text and 'd/m/yyyy' text (the usual way dates are written in Singapore).
 */
function dateKey_(value) {
  if (value === null || value === undefined || value === '') return '';
  if (Object.prototype.toString.call(value) === '[object Date]') {
    if (isNaN(value.getTime())) return '';
    return Utilities.formatDate(value, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  }
  const text = String(value).trim();
  let m = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return keyFromParts_(+m[1], +m[2], +m[3]);
  m = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return keyFromParts_(+m[3], +m[2], +m[1]);
  return '';
}

function keyFromParts_(year, month, day) {
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return '';
  return d.toISOString().slice(0, 10);
}

function keyToUtc_(key) {
  return new Date(key + 'T00:00:00Z');
}

function addDays_(key, days) {
  const d = keyToUtc_(key);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 0 = Sunday ... 6 = Saturday. */
function weekdayOf_(key) {
  return keyToUtc_(key).getUTCDay();
}

/** Whole days from a to b (b - a). */
function daysBetween_(a, b) {
  return Math.round((keyToUtc_(b) - keyToUtc_(a)) / 86400000);
}

/** Monday of the week that contains key. */
function mondayOf_(key) {
  const wd = weekdayOf_(key);
  return addDays_(key, wd === 0 ? -6 : 1 - wd);
}

/** 'Mon 5 Jan' */
function shortDateLabel_(key) {
  const d = keyToUtc_(key);
  return SMILE.DAYS[d.getUTCDay()].slice(0, 3) + ' ' + d.getUTCDate() + ' ' + SMILE.MONTHS[d.getUTCMonth()].slice(0, 3);
}

/** '5 Jan 2027' */
function longDateLabel_(key) {
  const d = keyToUtc_(key);
  return d.getUTCDate() + ' ' + SMILE.MONTHS[d.getUTCMonth()].slice(0, 3) + ' ' + d.getUTCFullYear();
}

/** 'Jan 2027' for the month containing key. */
function monthLabel_(key) {
  const d = keyToUtc_(key);
  return SMILE.MONTHS[d.getUTCMonth()].slice(0, 3) + ' ' + d.getUTCFullYear();
}

/** First day of the month containing key, as a key. */
function monthStart_(key) {
  return key.slice(0, 8) + '01';
}

function addMonths_(monthStartKey, n) {
  const d = keyToUtc_(monthStartKey);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
}

/** Every date key in the month that starts at monthStartKey. */
function daysInMonth_(monthStartKey) {
  const out = [];
  let key = monthStartKey;
  while (key.slice(0, 7) === monthStartKey.slice(0, 7)) {
    out.push(key);
    key = addDays_(key, 1);
  }
  return out;
}

/** 'Monday', 'mon', 'Mon.' -> 1; unknown -> -1. */
function parseWeekday_(value) {
  const text = String(value || '').trim().toLowerCase().replace(/[^a-z]/g, '');
  if (text.length < 3) return -1;
  for (let i = 0; i < SMILE.DAYS.length; i++) {
    if (SMILE.DAYS[i].toLowerCase().indexOf(text) === 0) return i;
  }
  return -1;
}

/**
 * Reads the month picker on a centre tab. Returns the month's first day as a
 * key. Accepts 'This month', 'Jan 2027', 'January 2027' or a Date (Sheets may
 * turn 'Jan 2027' into a date).
 */
function parseMonthChoice_(value, todayKeyValue) {
  if (Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime())) {
    return monthStart_(dateKey_(value));
  }
  const text = String(value || '').trim().toLowerCase();
  const m = text.match(/^([a-z]+)\s+(\d{4})$/);
  if (m) {
    for (let i = 0; i < SMILE.MONTHS.length; i++) {
      const name = SMILE.MONTHS[i].toLowerCase();
      if (m[1].length >= 3 && name.indexOf(m[1]) === 0) {
        return keyFromParts_(+m[2], i + 1, 1);
      }
    }
  }
  return monthStart_(todayKeyValue);
}

/** Time of day like '9:05' from a Date or milliseconds. */
function timeLabel_(value) {
  const d = typeof value === 'number' ? new Date(value) : value;
  if (!d || isNaN(d.getTime())) return '';
  return Utilities.formatDate(d, Session.getScriptTimeZone(), 'H:mm');
}

// ---------------------------------------------------------------- text

function cleanText_(value) {
  return String(value === null || value === undefined ? '' : value).replace(/\s+/g, ' ').trim();
}

/** For comparing names: lower case, no punctuation, single spaces. */
function normName_(value) {
  return cleanText_(value)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9 ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** For comparing centre names: lower case letters and digits only. */
function normKey_(value) {
  return cleanText_(value).toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Pulls a card ID like SM0012 out of whatever a scanner typed. */
function extractId_(raw) {
  const m = String(raw || '').toUpperCase().match(new RegExp(SMILE.ID_PREFIX + '\\d{' + SMILE.ID_DIGITS + ',}'));
  return m ? m[0] : '';
}

function formatId_(n) {
  let digits = String(n);
  while (digits.length < SMILE.ID_DIGITS) digits = '0' + digits;
  return SMILE.ID_PREFIX + digits;
}

function idNumber_(id) {
  const m = String(id || '').match(new RegExp('^' + SMILE.ID_PREFIX + '(\\d+)$'));
  return m ? parseInt(m[1], 10) : 0;
}

/** 'Volunteers', 'vol', 'TEACHER' -> 'Volunteer', 'Teacher'; unknown -> ''. */
function parseRole_(value) {
  const text = cleanText_(value).toLowerCase().replace(/s$/, '');
  if (!text) return '';
  for (let i = 0; i < SMILE.ROLES.length; i++) {
    const role = SMILE.ROLES[i].toLowerCase();
    if (text === role || (text.length >= 3 && role.indexOf(text) === 0)) return SMILE.ROLES[i];
  }
  return '';
}

function roleOrder_(role) {
  const i = SMILE.ROLES.indexOf(role);
  return i === -1 ? SMILE.ROLES.length : i;
}

function splitList_(value) {
  return String(value || '')
    .split(/\s*(?:,|;|\/|&|\n|\band\b)\s*/i)
    .map(cleanText_)
    .filter(function (s) { return s; });
}

function splitEmails_(value) {
  return String(value || '')
    .split(/[\s,;]+/)
    .map(function (s) { return s.trim(); })
    .filter(function (s) { return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s); });
}

function isYes_(value) {
  if (value === true) return true;
  return /^(y|yes|true|1)$/i.test(String(value || '').trim());
}

/**
 * Opens one of the project's HTML files (Scanner, Cards or Link). A file
 * typed in as "Scanner.html" is saved as "Scanner.html.html", so that name is
 * accepted too, and a missing file gets a message that says how to add it.
 */
function htmlFile_(name) {
  const names = [name, name + '.html', name + '.html.html'];
  for (let i = 0; i < names.length; i++) {
    try {
      return HtmlService.createHtmlOutputFromFile(names[i]);
    } catch (e) {
      /* try the next spelling */
    }
  }
  throw new Error('The ' + name + ' file is missing. In Apps Script, click + > HTML, call it ' + name +
    ' and paste ' + name + '.html into it.');
}

function escapeHtml_(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ---------------------------------------------------------------- security

/**
 * Menu, dialog and trigger functions call this first. It passes when the
 * person running the code is the account the code runs as: true for anyone
 * using the sheet's menu, and for the triggers. It fails for a visitor to the
 * scanner web app, which runs as the owner but on someone else's behalf.
 */
function requireAdmin_() {
  const active = Session.getActiveUser().getEmail();
  const effective = Session.getEffectiveUser().getEmail();
  if (!active || active !== effective) {
    throw new Error('Only people who can edit the Project SMILE sheet can do this.');
  }
  return active;
}

/**
 * For the timed triggers. A real trigger run passes an event with the
 * trigger's ID, which we check against this project's triggers; anything
 * else must pass requireAdmin_(). (Belt and braces: Google doesn't promise
 * the user's email is visible inside every trigger.)
 */
function requireAdminOrTrigger_(e) {
  const uid = e && typeof e === 'object' ? String(e.triggerUid || '') : '';
  if (uid) {
    const ours = ScriptApp.getProjectTriggers().some(function (t) { return String(t.getUniqueId()) === uid; });
    if (ours) return 'trigger';
  }
  return requireAdmin_();
}

function scannerKey_() {
  const props = PropertiesService.getScriptProperties();
  let key = props.getProperty('scannerKey');
  if (!key) {
    key = Utilities.getUuid().replace(/-/g, '');
    props.setProperty('scannerKey', key);
  }
  return key;
}

function checkScannerKey_(key) {
  const real = PropertiesService.getScriptProperties().getProperty('scannerKey');
  if (!real || typeof key !== 'string' || key !== real) {
    throw new Error('This scanner link is out of date. Ask your admin for the new scanner link.');
  }
}

// ---------------------------------------------------------------- sheet access

function ss_() {
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) return active;
  const id = PropertiesService.getScriptProperties().getProperty('spreadsheetId');
  if (!id) throw new Error('Run Project SMILE > Set up or repair from the sheet first.');
  return SpreadsheetApp.openById(id);
}

function sheet_(name) {
  const sheet = ss_().getSheetByName(name);
  if (!sheet) throw new Error('The "' + name + '" tab is missing. Run Project SMILE > Set up or repair.');
  return sheet;
}

/**
 * Reads a tab with headers in row 1 into objects keyed by header, so the code
 * keeps working if someone reorders the columns. Each object also gets _row,
 * its row number in the sheet.
 */
function readTable_(sheet) {
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  if (lastRow < 1 || lastCol < 1) return { headers: [], rows: [] };
  const values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  const headers = values[0].map(cleanText_);
  const rows = [];
  for (let r = 1; r < values.length; r++) {
    const obj = { _row: r + 1 };
    let blank = true;
    for (let c = 0; c < headers.length; c++) {
      if (!headers[c]) continue;
      obj[headers[c]] = values[r][c];
      if (values[r][c] !== '' && values[r][c] !== null) blank = false;
    }
    if (!blank) rows.push(obj);
  }
  return { headers: headers, rows: rows };
}

/** Turns objects into rows in the order of the tab's headers. */
function toRows_(headers, objects) {
  return objects.map(function (obj) {
    return headers.map(function (h) {
      return h && Object.prototype.hasOwnProperty.call(obj, h) ? obj[h] : '';
    });
  });
}

/** Appends objects under the last row, in one write. */
function appendObjects_(sheet, headers, objects) {
  if (!objects.length) return;
  const rows = toRows_(headers, objects);
  const start = Math.max(sheet.getLastRow(), 1) + 1;
  if (sheet.getMaxRows() < start + rows.length - 1) {
    sheet.insertRowsAfter(sheet.getMaxRows(), start + rows.length - 1 - sheet.getMaxRows());
  }
  sheet.getRange(start, 1, rows.length, headers.length).setValues(rows);
}

/** Deletes sheet rows, bottom first so the numbers don't shift. */
function deleteRows_(sheet, rowNumbers) {
  rowNumbers.slice().sort(function (a, b) { return b - a; }).forEach(function (r) {
    sheet.deleteRow(r);
  });
}

// ---------------------------------------------------------------- settings and classes

function readSettings_() {
  const out = {};
  SETTINGS_ROWS.forEach(function (row) { out[row[0]] = row[1]; });
  const sheet = ss_().getSheetByName(SMILE.TABS.SETTINGS);
  if (sheet && sheet.getLastRow() > 1) {
    sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getValues().forEach(function (row) {
      const label = cleanText_(row[0]);
      if (label) out[label] = row[1];
    });
  }
  return {
    programme: cleanText_(out['Programme name']) || 'Project SMILE',
    managerEmails: splitEmails_(out['Manager emails']),
    emailHour: clampInt_(out['Monday email hour'], 0, 23, 8),
    notSeenWeeks: clampInt_(out['Not seen after (weeks)'], 1, 52, 3),
    namesOnCards: isYes_(out['Show names on cards']),
    phoneDigits: clampInt_(out['Phone digits'], 5, 15, 8),
    countryCode: String(out['Phone country code'] || '').replace(/\D/g, ''),
    webAppUrl: cleanText_(out['Scanner web app address']),
    standaloneUrl: cleanText_(out['Standalone scanner address']),
  };
}

function clampInt_(value, min, max, fallback) {
  const n = parseInt(value, 10);
  if (isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** Active classes: [{centre, weekday}] in the order of the Classes tab. */
function readClasses_() {
  const sheet = ss_().getSheetByName(SMILE.TABS.CLASSES);
  if (!sheet) return [];
  return readTable_(sheet).rows
    .filter(function (r) { return cleanText_(r.Centre) && isYes_(r.Active === '' ? 'Yes' : r.Active); })
    .map(function (r) { return { centre: cleanText_(r.Centre), weekday: parseWeekday_(r.Day) }; })
    .filter(function (c) { return c.weekday >= 0; });
}

/** Unique centre names from a list of classes, in order. */
function centresOf_(classes) {
  const seen = {};
  const out = [];
  classes.forEach(function (c) {
    if (!seen[c.centre]) {
      seen[c.centre] = true;
      out.push(c.centre);
    }
  });
  return out;
}

/** People as plain objects, keyed by ID. */
function readPeople_() {
  const sheet = ss_().getSheetByName(SMILE.TABS.PEOPLE);
  if (!sheet) return [];
  return readTable_(sheet).rows
    .filter(function (r) { return extractId_(r.ID) === cleanText_(r.ID).toUpperCase() && cleanText_(r.ID); })
    .map(function (r) {
      return {
        row: r._row,
        id: cleanText_(r.ID).toUpperCase(),
        name: cleanText_(r.Name),
        role: parseRole_(r.Role) || cleanText_(r.Role),
        phone: cleanText_(r.Phone),
        centres: splitList_(r.Centres),
        active: cleanText_(r.Status) !== SMILE.STATUS.INACTIVE,
        addedOn: dateKey_(r['Added on']),
        notes: cleanText_(r.Notes),
      };
    });
}

/** Check-ins from the Log that still count (not undone). */
function readLog_() {
  const sheet = ss_().getSheetByName(SMILE.TABS.LOG);
  if (!sheet) return [];
  return readTable_(sheet).rows.map(function (r) {
    return {
      row: r._row,
      time: r.Time,
      date: dateKey_(r.Date) || dateKey_(r.Time),
      centre: cleanText_(r.Centre),
      id: cleanText_(r.ID).toUpperCase(),
      name: cleanText_(r.Name),
      role: cleanText_(r.Role),
      how: cleanText_(r.How),
      status: cleanText_(r.Status) || SMILE.LOG_STATUS.IN,
      ref: cleanText_(r['Scan ref']),
      note: cleanText_(r.Note),
    };
  });
}

function countingEntries_(log) {
  return log.filter(function (e) { return e.status !== SMILE.LOG_STATUS.UNDONE && e.date && e.id; });
}

// ===== People.gs =====

/* Importing the existing list of volunteers and teachers.
 *
 * The admin pastes rows into the Import tab and chooses
 * Project SMILE > Import the pasted list. Good rows go to People with a new ID.
 * Rows that look like duplicates or mistakes go to "Check these" with the
 * reason, and nothing is lost: the admin can fix a row there and tick
 * "Add anyway?", or delete it. */

/** Menu: Import the pasted list. */
function importPastedList() {
  requireAdmin_();
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const result = importPastedList_(new Date());
    SpreadsheetApp.getUi().alert('Import finished', importMessage_(result), SpreadsheetApp.getUi().ButtonSet.OK);
    return result;
  } finally {
    lock.releaseLock();
  }
}

/** Menu: Add the ticked rows from "Check these". */
function addTickedRows() {
  requireAdmin_();
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const result = addTickedRows_(new Date());
    let message;
    if (!result.ticked) {
      message = 'Nothing is ticked. In "Check these", tick "Add anyway?" on the rows you have checked, then try again.';
    } else {
      message = 'Added ' + plural_(result.added.length, 'person', 'people') + '.';
      if (result.stillWrong.length) {
        message += '\n\n' + plural_(result.stillWrong.length, 'ticked row still has', 'ticked rows still have') +
          ' a mistake, so ' + (result.stillWrong.length === 1 ? 'it was' : 'they were') +
          ' left in "Check these" with the reason. Fix ' + (result.stillWrong.length === 1 ? 'it' : 'them') + ' and tick again.';
      }
    }
    SpreadsheetApp.getUi().alert('Check these', message, SpreadsheetApp.getUi().ButtonSet.OK);
    return result;
  } finally {
    lock.releaseLock();
  }
}

function importMessage_(result) {
  if (!result.read) {
    return 'The Import tab is empty. Paste your list under the headings (Name, Role, Phone, Centres, Notes), then try again.';
  }
  let message = 'Added ' + plural_(result.added.length, 'person', 'people') + ' to People, each with a new ID.';
  if (result.flagged.length) {
    message += '\n\n' + plural_(result.flagged.length, 'row looks', 'rows look') +
      ' like a duplicate or a mistake, so ' + (result.flagged.length === 1 ? 'it was' : 'they were') +
      ' set aside in "Check these" with a note saying why. Fix or delete ' +
      (result.flagged.length === 1 ? 'it' : 'them') + ' there. To add a row as it is, tick "Add anyway?" and choose Project SMILE > Add the ticked rows.';
  }
  message += '\n\nNext: print the cards with Project SMILE > Print QR cards.';
  return message;
}

function plural_(n, one, many) {
  return n + ' ' + (n === 1 ? one : many);
}

function importPastedList_(now) {
  const importSheet = sheet_(SMILE.TABS.IMPORT);
  const table = readTable_(importSheet);
  const pasted = table.rows.map(function (r) {
    return {
      sourceRow: r._row,
      name: r.Name,
      role: r.Role,
      phone: r.Phone,
      centres: r.Centres,
      notes: r.Notes,
    };
  });
  if (!pasted.length) return { read: 0, added: [], flagged: [] };

  const settings = readSettings_();
  const centres = centresOf_(readClasses_());
  const people = readPeople_();
  const checked = checkImportRows_(pasted, people, centres, settings, { skipDuplicateChecks: false });

  const added = addPeople_(checked.accepted, now);
  setAside_(checked.flagged, now);

  // Clear what was pasted, keeping the headings.
  if (importSheet.getLastRow() > 1) {
    importSheet.getRange(2, 1, importSheet.getLastRow() - 1, Math.max(importSheet.getLastColumn(), 1)).clearContent();
  }
  return { read: pasted.length, added: added, flagged: checked.flagged };
}

function addTickedRows_(now) {
  const reviewSheet = sheet_(SMILE.TABS.REVIEW);
  const table = readTable_(reviewSheet);
  const ticked = table.rows.filter(function (r) { return r['Add anyway?'] === true || isYes_(r['Add anyway?']); });
  if (!ticked.length) return { ticked: 0, added: [], stillWrong: [] };

  const rows = ticked.map(function (r) {
    return { sourceRow: r._row, name: r.Name, role: r.Role, phone: r.Phone, centres: r.Centres, notes: r.Notes };
  });
  const settings = readSettings_();
  const centres = centresOf_(readClasses_());
  const checked = checkImportRows_(rows, readPeople_(), centres, settings, { skipDuplicateChecks: true });
  const added = addPeople_(checked.accepted, now);

  // Rows that still have a mistake stay, unticked, with the new reason.
  const headers = table.headers;
  checked.flagged.forEach(function (f) {
    const values = headers.map(function (h) {
      if (h === 'Add anyway?') return false;
      if (h === 'Why it was set aside') return f.reasons.join(' ');
      const original = table.rows.filter(function (r) { return r._row === f.sourceRow; })[0];
      return original && Object.prototype.hasOwnProperty.call(original, h) ? original[h] : '';
    });
    reviewSheet.getRange(f.sourceRow, 1, 1, headers.length).setValues([values]);
  });
  deleteRows_(reviewSheet, checked.accepted.map(function (a) { return a.sourceRow; }));
  return { ticked: ticked.length, added: added, stillWrong: checked.flagged };
}

/**
 * Checks pasted rows. Pure: no sheet access, so it can be tested on its own.
 *
 * @param rows      [{sourceRow, name, role, phone, centres, notes}]
 * @param people    existing people, from readPeople_()
 * @param centres   centre names from the Classes tab
 * @param settings  from readSettings_()
 * @param options   {skipDuplicateChecks}: true when the admin has ticked
 *                  "Add anyway?", which means "I checked, they're different people"
 * @returns {accepted: [clean row], flagged: [{...row, reasons: [text]}]}
 */
function checkImportRows_(rows, people, centres, settings, options) {
  const accepted = [];
  const flagged = [];
  const seen = []; // earlier rows in this paste: {name, phone, label}

  rows.forEach(function (row, index) {
    const reasons = [];
    const name = cleanText_(row.name);
    const role = parseRole_(row.role);
    const phone = normalisePhone_(row.phone, settings);
    const centreCheck = matchCentres_(row.centres, centres);

    if (!name) reasons.push('The name is blank.');
    else if (!/[a-z]/i.test(name) && !/[^\x00-\x7f]/.test(name)) reasons.push('The name has no letters in it.');
    if (!cleanText_(row.role)) reasons.push('The role is blank: it should be ' + SMILE.ROLES.join(', ') + '.');
    else if (!role) reasons.push('"' + cleanText_(row.role) + '" isn\'t a role we know: it should be ' + SMILE.ROLES.join(', ') + '.');
    if (phone.problem) reasons.push(phone.problem);
    centreCheck.unknown.forEach(function (c) {
      reasons.push('"' + c + '" isn\'t a centre in the Classes tab' + (centreCheck.hint[c] ? ' (did you mean ' + centreCheck.hint[c] + '?).' : '.'));
    });

    const nName = normName_(name);
    if (!options.skipDuplicateChecks && nName) {
      const dup = findDuplicate_(nName, phone.digits, people, seen);
      if (dup) reasons.push(dup);
    }

    const clean = {
      sourceRow: row.sourceRow,
      name: name,
      role: role || cleanText_(row.role),
      phone: phone.display,
      centres: centreCheck.matched.join(', '),
      notes: cleanText_(row.notes),
    };
    seen.push({ name: nName, phone: phone.digits, label: 'row ' + (row.sourceRow || index + 2) + ' of what you pasted' });

    if (reasons.length) {
      flagged.push(Object.assign({}, clean, {
        // Keep what the admin typed, so they can see the mistake.
        phone: cleanText_(row.phone),
        centres: cleanText_(row.centres),
        reasons: reasons,
      }));
    } else {
      accepted.push(clean);
    }
  });
  return { accepted: accepted, flagged: flagged };
}

function findDuplicate_(nName, phoneDigits, people, seen) {
  const candidates = people.map(function (p) {
    return { name: normName_(p.name), phone: String(p.phone || '').replace(/\D/g, '').slice(-8), label: p.id + ' (' + p.name + ')' };
  }).concat(seen.map(function (s) {
    return { name: s.name, phone: s.phone ? s.phone.slice(-8) : '', label: s.label };
  }));
  const phone8 = phoneDigits ? phoneDigits.slice(-8) : '';
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (c.name === nName && phone8 && c.phone === phone8) return 'Looks like a duplicate of ' + c.label + ': same name and phone.';
  }
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (c.name === nName) return 'Same name as ' + c.label + '. If they are different people, tick "Add anyway?".';
  }
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (phone8 && c.phone === phone8) return 'Same phone number as ' + c.label + '. If that\'s right (a shared phone), tick "Add anyway?".';
  }
  return '';
}

/**
 * Phone numbers: removes spaces, dashes and the country code, then checks the
 * length. A blank phone is allowed. Returns {digits, display, problem}.
 */
function normalisePhone_(value, settings) {
  const raw = cleanText_(value);
  if (!raw) return { digits: '', display: '', problem: '' };
  let digits = raw.replace(/\D/g, '');
  const cc = settings.countryCode || '';
  const want = settings.phoneDigits || 8;
  if (cc && digits.length === cc.length + want && digits.indexOf(cc) === 0) digits = digits.slice(cc.length);
  if (/[a-z]/i.test(raw.replace(/^tel:?/i, '').replace(/\b(ext|hp|mobile|home)\b/gi, ''))) {
    return { digits: digits, display: raw, problem: 'The phone number "' + raw + '" has letters in it.' };
  }
  if (digits.length !== want) {
    return {
      digits: digits,
      display: raw,
      problem: 'The phone number "' + raw + '" has ' + digits.length + ' digit' + (digits.length === 1 ? '' : 's') +
        '; it should have ' + want + (digits.length < want ? ' (too short).' : ' (too long).'),
    };
  }
  if (cc === '65' && want === 8 && !/^[3689]/.test(digits)) {
    return { digits: digits, display: raw, problem: 'The phone number "' + raw + '" should start with 3, 6, 8 or 9.' };
  }
  const half = Math.ceil(digits.length / 2);
  return { digits: digits, display: digits.slice(0, half) + ' ' + digits.slice(half), problem: '' };
}

/**
 * Matches what was typed in Centres against the Classes tab, allowing for
 * capitals, spacing and short forms ("Kolam" for "Kolam CC").
 * Returns {matched: [centre], unknown: [typed], hint: {typed: suggestion}}.
 */
function matchCentres_(value, centres) {
  const matched = [];
  const unknown = [];
  const hint = {};
  const keyed = centres.map(function (c) { return { name: c, key: normKey_(c) }; });
  splitList_(value).forEach(function (typed) {
    const key = normKey_(typed);
    if (!key) return;
    let hit = keyed.filter(function (c) { return c.key === key; });
    if (!hit.length && key.length >= 3) hit = keyed.filter(function (c) { return c.key.indexOf(key) === 0; });
    if (hit.length === 1) {
      if (matched.indexOf(hit[0].name) === -1) matched.push(hit[0].name);
    } else {
      unknown.push(typed);
      if (hit.length > 1) hint[typed] = hit.map(function (h) { return h.name; }).join(' or ');
    }
  });
  return { matched: matched, unknown: unknown, hint: hint };
}

/** Gives each accepted row a new ID and adds it to People. Returns the new people. */
function addPeople_(rows, now) {
  if (!rows.length) return [];
  const sheet = sheet_(SMILE.TABS.PEOPLE);
  const headers = readTable_(sheet).headers;
  const props = PropertiesService.getScriptProperties();
  let last = parseInt(props.getProperty('lastIdNumber') || '0', 10) || 0;
  readPeople_().forEach(function (p) { last = Math.max(last, idNumber_(p.id)); });
  const today = todayKey_(now);
  const added = rows.map(function (r) {
    last += 1;
    return {
      ID: formatId_(last),
      Name: r.name,
      Role: r.role,
      Phone: r.phone,
      Centres: r.centres,
      Status: SMILE.STATUS.ACTIVE,
      'Added on': today,
      Notes: r.notes,
    };
  });
  appendObjects_(sheet, headers, added);
  // Never hand out the same ID twice, even if a row is deleted later.
  props.setProperty('lastIdNumber', String(last));
  return added;
}

function setAside_(flagged, now) {
  if (!flagged.length) return;
  const sheet = sheet_(SMILE.TABS.REVIEW);
  const headers = readTable_(sheet).headers;
  const today = todayKey_(now);
  appendObjects_(sheet, headers, flagged.map(function (f) {
    return {
      'Add anyway?': false,
      'Why it was set aside': f.reasons.join(' '),
      Name: f.name,
      Role: f.role,
      Phone: f.phone,
      Centres: f.centres,
      Notes: f.notes,
      'Set aside on': today,
    };
  }));
  // New rows need their checkbox.
  const last = sheet.getLastRow();
  const col = headers.indexOf('Add anyway?') + 1;
  if (col > 0 && last > 1) sheet.getRange(2, col, last - 1, 1).insertCheckboxes();
}

// ===== CheckIn.gs =====

/* The scanner page and the check-ins it sends.
 *
 * The page is a web app (Deploy > New deployment > Web app, execute as: Me,
 * who has access: Anyone). It only works with the scanner key in its address,
 * and it only ever sends card IDs. The page keeps a queue on the device, so
 * scans made while the Wi-Fi is down are sent when it comes back. Every scan
 * has its own reference, so sending the same scan twice only counts once. */

/** Web app entry point: the scanner page. */
function doGet(e) {
  const params = (e && e.parameter) || {};
  let ok = false;
  try {
    checkScannerKey_(params.key);
    ok = true;
  } catch (err) {
    ok = false;
  }
  if (!ok) {
    return HtmlService.createHtmlOutput(
      '<!DOCTYPE html><html><head><meta charset="utf-8"></head>' +
      '<body style="font-family:system-ui,sans-serif;font-size:20px;line-height:1.5;padding:24px;max-width:36em">' +
      '<h1 style="font-size:28px">This scanner link isn\'t complete</h1>' +
      '<p>Ask your admin for the scanner link. They can find it in the sheet under ' +
      '<b>Project SMILE &gt; Get the scanner link</b>.</p></body></html>')
      .setTitle('Project SMILE check-in')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1');
  }
  return htmlFile_('Scanner')
    .setTitle(readSettings_().programme + ' check-in')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/**
 * The standalone scanner page (hosted outside Google, see README) talks to the
 * sheet through here. Body: {"fn": "apiSync", "args": [...]} sent as
 * text/plain, so the browser doesn't need a CORS preflight.
 */
function doPost(e) {
  let out;
  try {
    const request = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const api = {
      apiBootstrap: apiBootstrap,
      apiSync: apiSync,
      apiRefreshCentre: apiRefreshCentre,
    };
    const fn = api[request.fn];
    if (!fn) throw new Error('Unknown request.');
    out = { result: fn.apply(null, Array.isArray(request.args) ? request.args : []) };
  } catch (err) {
    out = { error: String((err && err.message) || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/**
 * Scanner page: what it needs to start. Names and IDs only: no phone
 * numbers. The page keeps this list in memory, never on the device.
 */
function apiBootstrap(key) {
  checkScannerKey_(key);
  const settings = readSettings_();
  const classes = readClasses_();
  const byCentre = {};
  classes.forEach(function (c) {
    (byCentre[c.centre] = byCentre[c.centre] || []).push(c.weekday);
  });
  const people = readPeople_()
    .filter(function (p) { return p.active; })
    .map(function (p) { return { id: p.id, name: p.name, role: p.role }; })
    .sort(function (a, b) { return a.name.localeCompare(b.name); });
  const now = new Date();
  return {
    programme: settings.programme,
    centres: centresOf_(classes).map(function (name) { return { name: name, weekdays: byCentre[name] }; }),
    people: people,
    today: todayKey_(now),
    serverTime: now.getTime(),
    idPattern: SMILE.ID_PREFIX + '\\d{' + SMILE.ID_DIGITS + ',}',
  };
}

/**
 * Scanner page: sends queued check-ins and undos.
 *
 * @param key  the scanner key
 * @param ops  [{type: 'in', ref, id, centre, time, how, device}
 *              | {type: 'undo', ref}]
 * @returns {results: [{ref, status, message, name?, role?, time?}], serverTime}
 *          status is one of ok, already, unknown, undone, invalid.
 */
function apiSync(key, ops) {
  checkScannerKey_(key);
  if (!Array.isArray(ops)) throw new Error('Nothing to send.');
  if (ops.length > SMILE.MAX_OPS_PER_SYNC) throw new Error('Too many scans in one go.');
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const results = applyOps_(ops, new Date());
    return { results: results, serverTime: Date.now() };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Scanner page: asks for a centre's attendance tab to be brought up to date.
 * The page calls this a little after a burst of scans; the hourly trigger
 * does it anyway.
 */
function apiRefreshCentre(key, centre) {
  checkScannerKey_(key);
  const cache = CacheService.getScriptCache();
  const cacheKey = 'refreshed:' + normKey_(centre);
  if (cache.get(cacheKey)) return { refreshed: false };
  const classes = readClasses_();
  if (centresOf_(classes).indexOf(cleanText_(centre)) === -1) return { refreshed: false };
  cache.put(cacheKey, '1', 20);
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return { refreshed: false };
  try {
    refreshCentreTab_(cleanText_(centre), { classes: classes });
    return { refreshed: true };
  } finally {
    lock.releaseLock();
  }
}

function applyOps_(ops, now) {
  const sheet = sheet_(SMILE.TABS.LOG);
  const table = readTable_(sheet);
  const headers = table.headers;
  const classes = readClasses_();
  const centres = centresOf_(classes);
  const people = {};
  readPeople_().forEach(function (p) { people[p.id] = p; });

  const byRef = {};
  const firstToday = {}; // id|centre|date -> log row
  table.rows.forEach(function (r) {
    const entry = {
      row: r._row,
      ref: cleanText_(r['Scan ref']),
      id: cleanText_(r.ID).toUpperCase(),
      centre: cleanText_(r.Centre),
      date: dateKey_(r.Date) || dateKey_(r.Time),
      time: r.Time,
      status: cleanText_(r.Status) || SMILE.LOG_STATUS.IN,
    };
    if (entry.ref) byRef[entry.ref] = entry;
    if (entry.status !== SMILE.LOG_STATUS.UNDONE) {
      const k = entry.id + '|' + entry.centre + '|' + entry.date;
      if (!firstToday[k]) firstToday[k] = entry;
    }
  });

  const toAppend = [];
  const statusCol = headers.indexOf('Status') + 1;
  const results = [];

  ops.forEach(function (op) {
    const ref = cleanText_(op && op.ref).slice(0, 64);
    if (!ref) {
      results.push({ ref: '', status: 'invalid', message: 'This scan has no reference.' });
      return;
    }

    if (op.type === 'undo') {
      const target = byRef[ref];
      if (!target) {
        results.push({ ref: ref, status: 'undone', message: 'Nothing to undo.' });
        return;
      }
      if (target.status !== SMILE.LOG_STATUS.UNDONE) {
        target.status = SMILE.LOG_STATUS.UNDONE;
        if (target.row && statusCol > 0) {
          sheet.getRange(target.row, statusCol).setValue(SMILE.LOG_STATUS.UNDONE);
        } else if (target.pending) {
          target.pending.Status = SMILE.LOG_STATUS.UNDONE;
        }
        const k = target.id + '|' + target.centre + '|' + target.date;
        if (firstToday[k] === target) delete firstToday[k];
      }
      results.push({ ref: ref, status: 'undone', message: 'Check-in undone.' });
      return;
    }

    // A check-in. Sent before? Then answer the same way again.
    if (byRef[ref]) {
      const earlier = byRef[ref];
      const p = people[earlier.id];
      results.push({
        ref: ref,
        status: earlier.status === SMILE.LOG_STATUS.UNDONE ? 'undone' : 'ok',
        message: 'Checked in.',
        name: p ? p.name : '',
        role: p ? p.role : '',
        time: timeLabel_(earlier.time),
      });
      return;
    }

    const id = extractId_(op.id);
    const centre = cleanText_(op.centre);
    if (!id) {
      results.push({ ref: ref, status: 'invalid', message: 'That isn\'t a card number.' });
      return;
    }
    if (centres.indexOf(centre) === -1) {
      results.push({ ref: ref, status: 'invalid', message: 'Pick a centre at the top of the page first.' });
      return;
    }
    const person = people[id];
    if (!person) {
      results.push({ ref: ref, status: 'unknown', message: 'Card ' + id + ' isn\'t on the People list.' });
      return;
    }

    const timing = scanTime_(op.time, now);
    const date = todayKey_(timing.time);
    const k = id + '|' + centre + '|' + date;
    if (firstToday[k]) {
      results.push({
        ref: ref,
        status: 'already',
        message: 'Already checked in at ' + timeLabel_(firstToday[k].time) + '.',
        name: person.name,
        role: person.role,
        time: timeLabel_(firstToday[k].time),
      });
      return;
    }

    const notes = [];
    if (timing.note) notes.push(timing.note);
    if (!person.active) notes.push('Marked inactive on People.');
    const usual = classes.some(function (c) { return c.centre === centre && c.weekday === weekdayOf_(date); });
    if (!usual) notes.push('Not a usual class day for this centre.');

    const row = {
      Time: timing.time,
      Date: date,
      Centre: centre,
      ID: id,
      Name: person.name,
      Role: person.role,
      How: SMILE.HOW.indexOf(op.how) === -1 ? '' : op.how,
      Device: cleanText_(op.device).slice(0, 40),
      Status: SMILE.LOG_STATUS.IN,
      'Scan ref': ref,
      Received: now,
      Note: notes.join(' '),
    };
    toAppend.push(row);
    const entry = { ref: ref, id: id, centre: centre, date: date, time: timing.time, status: SMILE.LOG_STATUS.IN, pending: row };
    byRef[ref] = entry;
    firstToday[k] = entry;
    results.push({
      ref: ref,
      status: 'ok',
      message: 'Checked in.',
      name: person.name,
      role: person.role,
      time: timeLabel_(timing.time),
    });
  });

  appendObjects_(sheet, headers, toAppend);
  return results;
}

/**
 * The time a scan happened. Scans sent late (after the Wi-Fi came back) keep
 * the time the device recorded, unless that time is impossible.
 */
function scanTime_(clientMs, now) {
  const n = Number(clientMs);
  if (!isFinite(n) || n <= 0) return { time: now, note: 'Scan time missing; used the time it arrived.' };
  const ahead = n - now.getTime();
  const age = now.getTime() - n;
  if (ahead > SMILE.MAX_SCAN_AHEAD_MINUTES * 60000) {
    return { time: now, note: 'The device clock was ahead; used the time it arrived.' };
  }
  if (age > SMILE.MAX_SCAN_AGE_DAYS * 86400000) {
    return { time: now, note: 'The scan was more than ' + SMILE.MAX_SCAN_AGE_DAYS + ' days old; used the time it arrived.' };
  }
  return { time: new Date(Math.min(n, now.getTime())), note: '' };
}

// ===== Attendance.gs =====

/* Monthly attendance tabs (one per centre) and the Dashboard.
 *
 * Both are rebuilt from the Log, so nobody types attendance up: every hour
 * (trigger), shortly after scans (the scanner page asks), when someone picks
 * another month on a centre tab, and from the menu. */

const CENTRE_TAB = { TITLE_ROW: 1, MONTH_ROW: 2, NOTE_ROW: 3, HEADER_ROW: 5, MARK: '✓' };

/** Menu: Refresh attendance now. */
function refreshAttendanceNow() {
  requireAdmin_();
  refreshAll_();
  ss_().toast('Attendance tabs and Dashboard are up to date.', 'Project SMILE', 5);
}

/** Simple trigger: picking a month on a centre tab rebuilds that tab. */
function onEdit(e) {
  if (!e || !e.range || typeof e.range.getSheet !== 'function') return;
  const sheet = e.range.getSheet();
  if (e.range.getRow() !== CENTRE_TAB.MONTH_ROW || e.range.getColumn() !== 2) return;
  const centres = centresOf_(readClasses_());
  if (centres.indexOf(sheet.getName()) === -1) return;
  refreshCentreTab_(sheet.getName(), {});
}

/** Rebuilds every centre tab and the Dashboard. */
function refreshAll_() {
  const ctx = {
    classes: readClasses_(),
    people: readPeople_(),
    entries: countingEntries_(readLog_()),
    settings: readSettings_(),
  };
  centresOf_(ctx.classes).forEach(function (centre) { refreshCentreTab_(centre, ctx); });
  refreshDashboard_(ctx);
}

// ---------------------------------------------------------------- pure logic

/**
 * The month grid for one centre. Pure: no sheet access.
 *
 * Columns: every usual class date in the month, plus any other date someone
 * checked in at this centre (a make-up class, say), so no check-in is hidden.
 * Rows: active people based at this centre, plus anyone who checked in here
 * that month. Teachers first, then volunteers, then seniors, then by name.
 */
function attendanceGrid_(centre, monthStartKey, todayKeyValue, classes, people, entries) {
  const weekdays = classes.filter(function (c) { return c.centre === centre; }).map(function (c) { return c.weekday; });
  const month = monthStartKey.slice(0, 7);
  const here = entries.filter(function (e) { return e.centre === centre && e.date.slice(0, 7) === month; });

  const dateSet = {};
  daysInMonth_(monthStartKey).forEach(function (key) {
    if (weekdays.indexOf(weekdayOf_(key)) !== -1) dateSet[key] = true;
  });
  here.forEach(function (e) {
    if (!dateSet[e.date]) dateSet[e.date] = 'extra';
  });
  const dates = Object.keys(dateSet).sort().map(function (key) {
    return { key: key, label: shortDateLabel_(key), usual: dateSet[key] === true, future: key > todayKeyValue };
  });

  const byId = {};
  people.forEach(function (p) { byId[p.id] = p; });
  const rowIds = [];
  people.forEach(function (p) {
    if (p.active && p.centres.indexOf(centre) !== -1) rowIds.push(p.id);
  });
  here.forEach(function (e) {
    if (rowIds.indexOf(e.id) === -1) rowIds.push(e.id);
  });

  const seen = {};
  here.forEach(function (e) { seen[e.id + '|' + e.date] = true; });

  const rows = rowIds.map(function (id) {
    const p = byId[id];
    const fromLog = here.filter(function (e) { return e.id === id; })[0];
    const marks = dates.map(function (d) { return !!seen[id + '|' + d.key]; });
    return {
      id: id,
      name: p ? p.name : (fromLog ? fromLog.name : id),
      role: p ? p.role : (fromLog ? fromLog.role : ''),
      marks: marks,
      total: marks.filter(Boolean).length,
    };
  }).sort(function (a, b) {
    return roleOrder_(a.role) - roleOrder_(b.role) || a.name.localeCompare(b.name);
  });

  const totals = dates.map(function (d, i) {
    return rows.filter(function (r) { return r.marks[i]; }).length;
  });
  return { centre: centre, month: monthStartKey, dates: dates, rows: rows, totals: totals };
}

/**
 * Everything the Monday email and the Dashboard show. Pure.
 *
 * lastWeek:  each class in the Monday-to-Sunday week before this one, with
 *            who checked in, counted by role.
 *  thisMonth: per centre, classes so far this month and check-ins.
 *  notSeen:   active people not seen for notSeenWeeks weeks (or never, if
 *            they were added that long ago), longest first.
 */
function summary_(todayKeyValue, classes, people, entries, notSeenWeeks) {
  const weekStart = addDays_(mondayOf_(todayKeyValue), -7);
  const weekEnd = addDays_(weekStart, 6);
  const centres = centresOf_(classes);
  const byId = {};
  people.forEach(function (p) { byId[p.id] = p; });

  function sessionsBetween(from, to, centre) {
    const weekdays = classes.filter(function (c) { return c.centre === centre; }).map(function (c) { return c.weekday; });
    const set = {};
    for (let key = from; key <= to; key = addDays_(key, 1)) {
      if (weekdays.indexOf(weekdayOf_(key)) !== -1) set[key] = true;
    }
    entries.forEach(function (e) {
      if (e.centre === centre && e.date >= from && e.date <= to && !set[e.date]) set[e.date] = 'extra';
    });
    return Object.keys(set).sort().map(function (key) {
      const who = entries.filter(function (e) { return e.centre === centre && e.date === key; });
      const counts = {};
      SMILE.ROLES.forEach(function (r) { counts[r] = 0; });
      const names = [];
      const ids = {};
      who.forEach(function (e) {
        if (ids[e.id]) return;
        ids[e.id] = true;
        const p = byId[e.id];
        const role = p ? p.role : e.role;
        counts[role] = (counts[role] || 0) + 1;
        names.push(p ? p.name : (e.name || e.id));
      });
      return {
        centre: centre,
        date: key,
        label: shortDateLabel_(key),
        usual: set[key] === true,
        counts: counts,
        total: names.length,
        names: names.sort(),
      };
    });
  }

  const lastWeek = [];
  centres.forEach(function (centre) {
    sessionsBetween(weekStart, weekEnd, centre).forEach(function (s) { lastWeek.push(s); });
  });
  lastWeek.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : centres.indexOf(a.centre) - centres.indexOf(b.centre); });

  const monthFrom = monthStart_(todayKeyValue);
  const thisMonth = centres.map(function (centre) {
    const sessions = sessionsBetween(monthFrom, todayKeyValue, centre).filter(function (s) {
      // A usual class day with no check-ins at all is counted only once it's over.
      return s.total > 0 || s.date < todayKeyValue;
    });
    const checkIns = sessions.reduce(function (n, s) { return n + s.total; }, 0);
    return {
      centre: centre,
      classes: sessions.length,
      checkIns: checkIns,
      average: sessions.length ? Math.round((checkIns / sessions.length) * 10) / 10 : 0,
    };
  });

  const lastSeen = {};
  entries.forEach(function (e) {
    if (!lastSeen[e.id] || e.date > lastSeen[e.id]) lastSeen[e.id] = e.date;
  });
  const cutoff = addDays_(todayKeyValue, -7 * notSeenWeeks);
  const notSeen = people
    .filter(function (p) { return p.active; })
    .filter(function (p) {
      const seenOn = lastSeen[p.id];
      if (seenOn) return seenOn <= cutoff;
      return !p.addedOn || p.addedOn <= cutoff;
    })
    .map(function (p) {
      return {
        id: p.id,
        name: p.name,
        role: p.role,
        centres: p.centres.join(', '),
        lastSeen: lastSeen[p.id] || '',
        addedOn: p.addedOn,
      };
    })
    .sort(function (a, b) {
      return (a.lastSeen || '0000') < (b.lastSeen || '0000') ? -1 : (a.lastSeen || '0000') > (b.lastSeen || '0000') ? 1 : a.name.localeCompare(b.name);
    });

  return {
    today: todayKeyValue,
    weekStart: weekStart,
    weekEnd: weekEnd,
    lastWeek: lastWeek,
    month: monthFrom,
    thisMonth: thisMonth,
    notSeen: notSeen,
    notSeenWeeks: notSeenWeeks,
  };
}

function lastSeenLabel_(item) {
  if (item.lastSeen) return longDateLabel_(item.lastSeen);
  return item.addedOn ? 'Never (added ' + longDateLabel_(item.addedOn) + ')' : 'Never';
}

// ---------------------------------------------------------------- writing tabs

function ensureSize_(sheet, rows, cols) {
  if (sheet.getMaxRows() < rows) sheet.insertRowsAfter(sheet.getMaxRows(), rows - sheet.getMaxRows());
  if (sheet.getMaxColumns() < cols) sheet.insertColumnsAfter(sheet.getMaxColumns(), cols - sheet.getMaxColumns());
}

/** Clears everything from row `fromRow` down, contents and formatting. */
function clearFrom_(sheet, fromRow) {
  const rows = sheet.getMaxRows() - fromRow + 1;
  if (rows > 0) sheet.getRange(fromRow, 1, rows, sheet.getMaxColumns()).clear();
}

function monthOptions_(todayKeyValue) {
  const thisMonth = monthStart_(todayKeyValue);
  const out = [SMILE.THIS_MONTH];
  for (let i = 1; i >= -12; i--) out.push(monthLabel_(addMonths_(thisMonth, i)));
  return out;
}

function refreshCentreTab_(centre, ctx) {
  const ss = ss_();
  const classes = ctx.classes || readClasses_();
  const people = ctx.people || readPeople_();
  const entries = ctx.entries || countingEntries_(readLog_());
  const now = new Date();
  const today = todayKey_(now);

  let sheet = ss.getSheetByName(centre);
  const isNew = !sheet;
  if (isNew) sheet = ss.insertSheet(centre);
  ensureSize_(sheet, 10, 8);

  const monthCell = sheet.getRange(CENTRE_TAB.MONTH_ROW, 2);
  let choice = monthCell.getValue();
  if (choice === '' || choice === null) choice = SMILE.THIS_MONTH;
  const monthStartKey = parseMonthChoice_(choice, today);

  const grid = attendanceGrid_(centre, monthStartKey, today, classes, people, entries);
  const width = 3 + grid.dates.length + 1;
  const height = CENTRE_TAB.HEADER_ROW + grid.rows.length + 2;
  ensureSize_(sheet, height + 2, width);

  sheet.getRange(CENTRE_TAB.TITLE_ROW, 1).setValue(centre + ': attendance').setFontWeight('bold').setFontSize(16);
  sheet.getRange(CENTRE_TAB.MONTH_ROW, 1).setValue('Month').setFontWeight('bold');
  monthCell.setNumberFormat('@');
  monthCell.setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(monthOptions_(today), true).setAllowInvalid(true).build());
  if (isNew || monthCell.getValue() === '') monthCell.setValue(SMILE.THIS_MONTH);
  monthCell.setBackground('#fff4c2').setFontWeight('bold');

  const hasExtra = grid.dates.some(function (d) { return !d.usual; });
  sheet.getRange(CENTRE_TAB.NOTE_ROW, 1)
    .setValue('Showing ' + SMILE.MONTHS[+monthStartKey.slice(5, 7) - 1] + ' ' + monthStartKey.slice(0, 4) +
      '. Fills itself in from the Log, so please don\'t type here. Choose another month in B2. ' +
      (hasExtra ? '* = not a usual class day. ' : '') +
      'Updated ' + Utilities.formatDate(now, Session.getScriptTimeZone(), 'd MMM yyyy, H:mm') + '.')
    .setFontStyle('italic').setFontColor('#555555');

  clearFrom_(sheet, CENTRE_TAB.HEADER_ROW - 1);

  if (!grid.dates.length && !grid.rows.length) {
    sheet.getRange(CENTRE_TAB.HEADER_ROW, 1).setValue('No classes or check-ins this month.');
    return grid;
  }

  const header = ['Name', 'Role', 'ID'].concat(grid.dates.map(function (d) {
    return d.label + (d.usual ? '' : ' *');
  })).concat(['Total']);
  const body = grid.rows.map(function (r) {
    return [r.name, r.role, r.id].concat(r.marks.map(function (m) { return m ? CENTRE_TAB.MARK : ''; })).concat([r.total]);
  });
  const footer = ['Checked in', '', ''].concat(grid.totals.map(function (t, i) {
    return grid.dates[i].future ? '' : t;
  })).concat([grid.totals.reduce(function (a, b) { return a + b; }, 0)]);

  const values = [header].concat(body).concat([footer]);
  const block = sheet.getRange(CENTRE_TAB.HEADER_ROW, 1, values.length, width);
  block.setNumberFormat('@');
  block.setValues(values);
  sheet.getRange(CENTRE_TAB.HEADER_ROW, 1, 1, width).setFontWeight('bold').setBackground('#e8eefc').setWrap(true);
  sheet.getRange(CENTRE_TAB.HEADER_ROW + values.length - 1, 1, 1, width).setFontWeight('bold').setBackground('#f1f1f1');
  if (grid.dates.length) {
    sheet.getRange(CENTRE_TAB.HEADER_ROW, 4, values.length, grid.dates.length).setHorizontalAlignment('center');
    grid.dates.forEach(function (d, i) {
      if (d.future) sheet.getRange(CENTRE_TAB.HEADER_ROW + 1, 4 + i, Math.max(body.length, 1), 1).setBackground('#f6f6f6');
    });
  }
  sheet.setFrozenRows(CENTRE_TAB.HEADER_ROW);
  sheet.setFrozenColumns(1);
  sheet.setColumnWidth(1, 200);
  return grid;
}

function refreshDashboard_(ctx) {
  const ss = ss_();
  let sheet = ss.getSheetByName(SMILE.TABS.DASHBOARD);
  if (!sheet) sheet = ss.insertSheet(SMILE.TABS.DASHBOARD, 0);
  const settings = ctx.settings || readSettings_();
  const now = new Date();
  const s = summary_(todayKey_(now), ctx.classes, ctx.people, ctx.entries, settings.notSeenWeeks);

  const rows = [];
  const styles = []; // [rowIndex, kind]
  function add(row, kind) {
    rows.push(row);
    if (kind) styles.push([rows.length, kind]);
  }

  add([settings.programme + ' dashboard'], 'title');
  add(['Updated ' + Utilities.formatDate(now, Session.getScriptTimeZone(), 'd MMM yyyy, H:mm') +
    '. This tab rebuilds itself every hour. To update it now, use Project SMILE > Refresh attendance now.'], 'note');
  add([]);
  add(['Last week: ' + shortDateLabel_(s.weekStart) + ' to ' + shortDateLabel_(s.weekEnd) + ' ' + s.weekEnd.slice(0, 4)], 'section');
  add(['Centre', 'Date', 'Teachers', 'Volunteers', 'Seniors', 'Total', 'Note'], 'header');
  if (!s.lastWeek.length) add(['No classes last week.']);
  s.lastWeek.forEach(function (c) {
    add([c.centre, c.label, c.counts.Teacher || 0, c.counts.Volunteer || 0, c.counts.Senior || 0, c.total,
      (c.total ? '' : 'No check-ins. Was the class on?') + (c.usual ? '' : 'Not a usual class day.')]);
  });
  add([]);
  add(['This month so far (' + monthLabel_(s.month) + ')'], 'section');
  add(['Centre', 'Classes', 'Check-ins', 'Average per class'], 'header');
  s.thisMonth.forEach(function (m) { add([m.centre, m.classes, m.checkIns, m.average]); });
  add([]);
  add(['Not seen for ' + s.notSeenWeeks + ' weeks or more'], 'section');
  add(['Name', 'Role', 'ID', 'Centres', 'Last seen'], 'header');
  if (!s.notSeen.length) add(['Everyone has been seen in the last ' + s.notSeenWeeks + ' weeks.']);
  s.notSeen.forEach(function (p) { add([p.name, p.role, p.id, p.centres, lastSeenLabel_(p)]); });

  const width = 7;
  ensureSize_(sheet, rows.length + 2, width);
  sheet.getRange(1, 1, sheet.getMaxRows(), sheet.getMaxColumns()).clear();
  const values = rows.map(function (r) {
    const out = r.slice(0, width);
    while (out.length < width) out.push('');
    return out;
  });
  sheet.getRange(1, 1, values.length, width).setValues(values);
  styles.forEach(function (st) {
    const range = sheet.getRange(st[0], 1, 1, width);
    if (st[1] === 'title') range.setFontWeight('bold').setFontSize(16);
    if (st[1] === 'note') range.setFontStyle('italic').setFontColor('#555555');
    if (st[1] === 'section') range.setFontWeight('bold').setFontSize(12);
    if (st[1] === 'header') range.setFontWeight('bold').setBackground('#e8eefc');
  });
  sheet.setColumnWidth(1, 200);
  return s;
}

// ===== WeeklyEmail.gs =====

/* The Monday email to managers: last week's numbers and anyone who hasn't
 * been seen in three weeks. Sent by a weekly trigger (set up by
 * Set up or repair) from the account that ran setup. */

/** Trigger, every Monday morning. */
function smileWeeklyEmail(e) {
  requireAdminOrTrigger_(e);
  // A trigger that fires twice, or a second copy of the trigger, sends once.
  const props = PropertiesService.getScriptProperties();
  const last = Number(props.getProperty('lastWeeklyEmail') || 0);
  if (last && Date.now() - last < 5 * 86400000) return { sent: false, reason: 'Already sent this week.' };
  const result = sendWeeklyEmail_(new Date());
  if (result.sent) props.setProperty('lastWeeklyEmail', String(Date.now()));
  return result;
}

/** Menu: Send the Monday email now (to check what it looks like). */
function sendWeeklyEmailNow() {
  requireAdmin_();
  const result = sendWeeklyEmail_(new Date());
  const ui = SpreadsheetApp.getUi();
  ui.alert('Monday email', result.sent
    ? 'Sent to ' + result.to.join(', ') + '.'
    : result.reason, ui.ButtonSet.OK);
  return result;
}

/** Trigger, every hour: keeps the centre tabs and the Dashboard fresh. */
function smileHourly(e) {
  requireAdminOrTrigger_(e);
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    refreshAll_();
  } finally {
    lock.releaseLock();
  }
}

function sendWeeklyEmail_(now) {
  const settings = readSettings_();
  if (!settings.managerEmails.length) {
    return { sent: false, reason: 'There is no manager email in the Settings tab, so nothing was sent.' };
  }
  const classes = readClasses_();
  const people = readPeople_();
  const entries = countingEntries_(readLog_());
  const s = summary_(todayKey_(now), classes, people, entries, settings.notSeenWeeks);
  const email = weeklyEmailContent_(s, settings, ss_().getUrl());
  MailApp.sendEmail({
    to: settings.managerEmails.join(','),
    subject: email.subject,
    body: email.text,
    htmlBody: email.html,
    name: settings.programme,
  });
  return { sent: true, to: settings.managerEmails, subject: email.subject };
}

/** Builds the email from summary_(). Pure. */
function weeklyEmailContent_(s, settings, sheetUrl) {
  const subject = settings.programme + ': attendance for the week of ' + longDateLabel_(s.weekStart);
  const totalCheckIns = s.lastWeek.reduce(function (n, c) { return n + c.total; }, 0);
  const empty = s.lastWeek.filter(function (c) { return !c.total; });

  const text = [];
  const html = [];
  const td = 'style="border:1px solid #ccc;padding:6px 10px;text-align:left"';
  const th = 'style="border:1px solid #ccc;padding:6px 10px;text-align:left;background:#eef2fb"';

  text.push('Last week (' + shortDateLabel_(s.weekStart) + ' to ' + shortDateLabel_(s.weekEnd) + '): ' +
    totalCheckIns + ' check-ins over ' + s.lastWeek.length + ' classes.');
  html.push('<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1a1a1a">');
  html.push('<h2 style="font-size:20px;margin:0 0 8px">Last week: ' + escapeHtml_(shortDateLabel_(s.weekStart)) + ' to ' +
    escapeHtml_(shortDateLabel_(s.weekEnd)) + '</h2>');
  html.push('<p style="margin:0 0 12px">' + totalCheckIns + ' check-ins over ' + s.lastWeek.length + ' classes.</p>');

  if (s.lastWeek.length) {
    html.push('<table style="border-collapse:collapse;margin:0 0 16px"><tr>' +
      ['Centre', 'Date', 'Teachers', 'Volunteers', 'Seniors', 'Total'].map(function (h) { return '<th ' + th + '>' + h + '</th>'; }).join('') +
      '</tr>');
    s.lastWeek.forEach(function (c) {
      const cells = [c.centre, c.label + (c.usual ? '' : ' (extra)'), c.counts.Teacher || 0, c.counts.Volunteer || 0, c.counts.Senior || 0, c.total];
      html.push('<tr>' + cells.map(function (v) { return '<td ' + td + '>' + escapeHtml_(v) + '</td>'; }).join('') + '</tr>');
      text.push('  ' + c.centre + ', ' + c.label + ': ' + c.total + ' (' + (c.counts.Teacher || 0) + ' teacher' +
        ((c.counts.Teacher || 0) === 1 ? '' : 's') + ', ' + (c.counts.Volunteer || 0) + ' volunteer' +
        ((c.counts.Volunteer || 0) === 1 ? '' : 's') + (c.counts.Senior ? ', ' + c.counts.Senior + ' senior' + (c.counts.Senior === 1 ? '' : 's') : '') + ')');
    });
    html.push('</table>');
  } else {
    html.push('<p>No classes last week.</p>');
  }
  if (empty.length) {
    const list = empty.map(function (c) { return c.centre + ' on ' + c.label; }).join('; ');
    html.push('<p style="margin:0 0 16px"><b>No check-ins at:</b> ' + escapeHtml_(list) + '. Was the class on, or did the scanner not send?</p>');
    text.push('', 'No check-ins at: ' + list + '. Was the class on, or did the scanner not send?');
  }

  text.push('', 'Not seen for ' + s.notSeenWeeks + ' weeks or more: ' + (s.notSeen.length || 'nobody') + '.');
  html.push('<h2 style="font-size:20px;margin:16px 0 8px">Not seen for ' + s.notSeenWeeks + ' weeks or more</h2>');
  if (s.notSeen.length) {
    html.push('<table style="border-collapse:collapse;margin:0 0 16px"><tr>' +
      ['Name', 'Role', 'Centres', 'Last seen'].map(function (h) { return '<th ' + th + '>' + h + '</th>'; }).join('') + '</tr>');
    s.notSeen.forEach(function (p) {
      html.push('<tr>' + [p.name, p.role, p.centres, lastSeenLabel_(p)].map(function (v) {
        return '<td ' + td + '>' + escapeHtml_(v) + '</td>';
      }).join('') + '</tr>');
      text.push('  ' + p.name + ' (' + p.role + (p.centres ? ', ' + p.centres : '') + '): last seen ' + lastSeenLabel_(p));
    });
    html.push('</table>');
  } else {
    html.push('<p>Everyone has been seen in the last ' + s.notSeenWeeks + ' weeks.</p>');
  }

  if (sheetUrl) {
    html.push('<p style="margin:16px 0 0"><a href="' + escapeHtml_(sheetUrl) + '">Open the attendance sheet</a> for the Dashboard and each centre\'s month.</p>');
    text.push('', 'Open the attendance sheet: ' + sheetUrl);
  }
  html.push('<p style="margin:16px 0 0;color:#666;font-size:13px">Sent automatically every Monday by ' +
    escapeHtml_(settings.programme) + '. To change who gets this email, edit "Manager emails" in the Settings tab.</p></div>');
  text.push('', 'Sent automatically every Monday. To change who gets this email, edit "Manager emails" in the Settings tab.');

  return { subject: subject, text: text.join('\n'), html: html.join('\n') };
}

// ===== Setup.gs =====

/* The Project SMILE menu, first-time setup, triggers and the scanner link. */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Project SMILE')
    .addItem('Set up or repair', 'setUp')
    .addSeparator()
    .addItem('Import the pasted list', 'importPastedList')
    .addItem('Add the ticked rows from "Check these"', 'addTickedRows')
    .addSeparator()
    .addItem('Print QR cards…', 'showCardsDialog')
    .addItem('Get the scanner link…', 'showScannerLinkDialog')
    .addSeparator()
    .addItem('Refresh attendance now', 'refreshAttendanceNow')
    .addItem('Send the Monday email now', 'sendWeeklyEmailNow')
    .addSeparator()
    .addSubMenu(SpreadsheetApp.getUi().createMenu('Testing and security')
      .addItem('Load made-up test data', 'loadDemoData')
      .addItem('Remove made-up test data', 'removeDemoData')
      .addSeparator()
      .addItem('Change the scanner key (old links stop working)', 'changeScannerKey'))
    .addToUi();
}

/** Menu: Set up or repair. Safe to run again: it never deletes data. */
function setUp() {
  const me = requireAdmin_();
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    setUp_(me);
  } finally {
    lock.releaseLock();
  }
  const ui = SpreadsheetApp.getUi();
  ui.alert('Project SMILE is set up',
    'All the tabs are ready, and the Dashboard refreshes every hour. The Monday email goes to ' +
    (readSettings_().managerEmails.join(', ') || 'nobody yet: add an address in Settings') + '.\n\n' +
    'Next steps:\n' +
    '1. Paste your list of volunteers and teachers into the Import tab, then choose Project SMILE > Import the pasted list.\n' +
    '2. Print the cards: Project SMILE > Print QR cards.\n' +
    '3. Deploy the scanner page (see the README), then open Project SMILE > Get the scanner link.\n\n' +
    'Just trying it out? Use Project SMILE > Testing and security > Load made-up test data.',
    ui.ButtonSet.OK);
}

function setUp_(me) {
  const ss = ss_();
  const props = PropertiesService.getScriptProperties();
  props.setProperty('spreadsheetId', ss.getId());
  ss.setSpreadsheetTimeZone(Session.getScriptTimeZone());

  // Settings: add any missing rows, keep the values already there.
  const settings = ensureTab_(SMILE.TABS.SETTINGS, SMILE.HEADERS.SETTINGS);
  const existing = settings.getLastRow() > 1
    ? settings.getRange(2, 1, settings.getLastRow() - 1, 1).getValues().map(function (r) { return cleanText_(r[0]); })
    : [];
  const missing = SETTINGS_ROWS.filter(function (row) { return existing.indexOf(row[0]) === -1; }).map(function (row) {
    const value = row[1] === null ? (row[0] === 'Manager emails' ? me : '') : row[1];
    return [row[0], value, row[2]];
  });
  if (missing.length) {
    settings.getRange(settings.getLastRow() + 1, 1, missing.length, 3).setValues(missing);
  }
  settings.getRange(2, 3, Math.max(settings.getLastRow() - 1, 1), 1).setFontColor('#555555').setWrap(true);
  settings.setColumnWidth(1, 210);
  settings.setColumnWidth(2, 260);
  settings.setColumnWidth(3, 480);

  // Classes: the pilot's five weekly classes, if the tab is empty.
  const classes = ensureTab_(SMILE.TABS.CLASSES, SMILE.HEADERS.CLASSES);
  if (classes.getLastRow() < 2) {
    classes.getRange(2, 1, DEFAULT_CLASSES.length, DEFAULT_CLASSES[0].length).setValues(DEFAULT_CLASSES);
  }
  const classRows = Math.max(classes.getMaxRows() - 1, 1);
  classes.getRange(2, 2, classRows, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(SMILE.DAYS, true).setAllowInvalid(false).build());
  classes.getRange(2, 3, classRows, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(['Yes', 'No'], true).setAllowInvalid(false).build());
  classes.setColumnWidth(1, 200);

  const people = ensureTab_(SMILE.TABS.PEOPLE, SMILE.HEADERS.PEOPLE);
  textColumns_(people, ['ID', 'Phone', 'Added on']);
  const peopleRows = Math.max(people.getMaxRows() - 1, 1);
  const peopleHeaders = readTable_(people).headers;
  people.getRange(2, peopleHeaders.indexOf('Role') + 1, peopleRows, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(SMILE.ROLES, true).setAllowInvalid(true).build());
  people.getRange(2, peopleHeaders.indexOf('Status') + 1, peopleRows, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList([SMILE.STATUS.ACTIVE, SMILE.STATUS.INACTIVE], true).setAllowInvalid(false).build());
  people.setColumnWidth(peopleHeaders.indexOf('Name') + 1, 200);

  const imp = ensureTab_(SMILE.TABS.IMPORT, SMILE.HEADERS.IMPORT);
  textColumns_(imp, ['Phone']);
  imp.getRange(1, 1).setNote(
    'Paste your list here, under these headings, starting in row 2. Role is Teacher, Volunteer or Senior. ' +
    'Centres can list more than one centre, separated by commas. Then choose Project SMILE > Import the pasted list.');

  const review = ensureTab_(SMILE.TABS.REVIEW, SMILE.HEADERS.REVIEW);
  textColumns_(review, ['Phone', 'Set aside on']);
  review.setColumnWidth(2, 360);
  review.getRange(1, 1).setNote(
    'Rows from the Import tab that look like duplicates or mistakes. Fix a row and tick "Add anyway?", then choose ' +
    'Project SMILE > Add the ticked rows. Delete rows you don\'t need.');

  const log = ensureTab_(SMILE.TABS.LOG, SMILE.HEADERS.LOG);
  textColumns_(log, ['Date', 'ID', 'Scan ref']);
  const logHeaders = readTable_(log).headers;
  log.getRange(2, logHeaders.indexOf('Time') + 1, Math.max(log.getMaxRows() - 1, 1), 1).setNumberFormat('yyyy-mm-dd hh:mm');
  log.getRange(2, logHeaders.indexOf('Received') + 1, Math.max(log.getMaxRows() - 1, 1), 1).setNumberFormat('yyyy-mm-dd hh:mm');
  warnBeforeEditing_(log, 'The scanner writes here. To cancel a check-in, change its Status to Undone rather than deleting the row.');

  scannerKey_();
  installTriggers_();
  refreshAll_();

  // Tab order: Dashboard, the centres, then the working tabs.
  const order = [SMILE.TABS.DASHBOARD].concat(centresOf_(readClasses_())).concat([
    SMILE.TABS.PEOPLE, SMILE.TABS.IMPORT, SMILE.TABS.REVIEW, SMILE.TABS.LOG, SMILE.TABS.CLASSES, SMILE.TABS.SETTINGS,
  ]);
  order.forEach(function (name, i) {
    const sheet = ss.getSheetByName(name);
    if (!sheet) return;
    ss.setActiveSheet(sheet);
    ss.moveActiveSheet(i + 1);
  });
  centresOf_(readClasses_()).concat([SMILE.TABS.DASHBOARD]).forEach(function (name) {
    const sheet = ss.getSheetByName(name);
    if (!sheet) return;
    // The month picker on a centre tab (B2) stays free to change.
    const free = name === SMILE.TABS.DASHBOARD ? [] : [sheet.getRange(CENTRE_TAB.MONTH_ROW, 2)];
    warnBeforeEditing_(sheet, 'This tab is rebuilt from the Log. Anything typed here will be replaced.', free);
  });
  // A new spreadsheet starts with an empty "Sheet1"; remove it if it's still empty.
  const blank = ss.getSheetByName('Sheet1');
  if (blank && blank.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(blank);
  ss.setActiveSheet(ss.getSheetByName(SMILE.TABS.DASHBOARD));
}

/** Makes sure a tab exists with the given headings in row 1, adding any that are missing. */
function ensureTab_(name, headers) {
  const ss = ss_();
  let sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name);
  if (sheet.getMaxColumns() < headers.length) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), headers.length - sheet.getMaxColumns());
  }
  const lastCol = Math.max(sheet.getLastColumn(), 1);
  const current = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(cleanText_);
  if (current.every(function (h) { return !h; })) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  } else {
    const toAdd = headers.filter(function (h) { return current.indexOf(h) === -1; });
    if (toAdd.length) {
      const start = current.length + 1;
      if (sheet.getMaxColumns() < start + toAdd.length - 1) {
        sheet.insertColumnsAfter(sheet.getMaxColumns(), start + toAdd.length - 1 - sheet.getMaxColumns());
      }
      sheet.getRange(1, start, 1, toAdd.length).setValues([toAdd]);
    }
  }
  const width = Math.max(sheet.getLastColumn(), headers.length);
  sheet.getRange(1, 1, 1, width).setFontWeight('bold').setBackground('#e8eefc');
  sheet.setFrozenRows(1);
  return sheet;
}

/** Stops Sheets turning phone numbers and IDs into numbers or dates. */
function textColumns_(sheet, names) {
  const headers = readTable_(sheet).headers;
  names.forEach(function (name) {
    const col = headers.indexOf(name) + 1;
    if (col > 0) sheet.getRange(2, col, Math.max(sheet.getMaxRows() - 1, 1), 1).setNumberFormat('@');
  });
}

/** Sheets shows a warning before anyone edits this tab (it doesn't stop them). */
function warnBeforeEditing_(sheet, description, unprotectedRanges) {
  const existing = sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET);
  if (existing.length) return;
  const protection = sheet.protect().setDescription(description).setWarningOnly(true);
  if (unprotectedRanges && unprotectedRanges.length) protection.setUnprotectedRanges(unprotectedRanges);
}

/** Hourly refresh and the Monday email. Replaces any copies already there. */
function installTriggers_() {
  const settings = readSettings_();
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (['smileHourly', 'smileWeeklyEmail'].indexOf(t.getHandlerFunction()) !== -1) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('smileHourly').timeBased().everyHours(1).create();
  ScriptApp.newTrigger('smileWeeklyEmail').timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(settings.emailHour).create();
}

// ---------------------------------------------------------------- scanner link

/** Menu: Get the scanner link. */
function showScannerLinkDialog() {
  requireAdmin_();
  const html = htmlFile_('Link').setWidth(640).setHeight(620);
  SpreadsheetApp.getUi().showModalDialog(html, 'Scanner link');
}

/** Link dialog: the links and a QR code to open the scanner on a phone. */
function scannerLinkInfo() {
  requireAdmin_();
  const settings = readSettings_();
  // Only the address pasted from Deploy. ScriptApp.getService().getUrl() can
  // give the test deployment's address, which phones can't open ("Sorry,
  // unable to open the file at this time").
  let base = settings.webAppUrl;
  if (base && !/\/exec$/.test(base)) base = '';
  const key = scannerKey_();
  const link = base ? base + '?key=' + encodeURIComponent(key) : '';
  const standalone = settings.standaloneUrl && base
    ? settings.standaloneUrl.replace(/#.*$/, '') + '#api=' + encodeURIComponent(base) + '&key=' + encodeURIComponent(key)
    : '';
  return {
    link: link,
    linkQr: link ? qrDataUrl_(link, 4) : '',
    standalone: standalone,
    standaloneQr: standalone ? qrDataUrl_(standalone, 3) : '',
  };
}

/** Link dialog: remember the web app address the admin pasted. */
function saveWebAppAddress(address) {
  requireAdmin_();
  const url = cleanText_(address);
  if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(url)) {
    throw new Error('That doesn\'t look like a web app address. It starts with https://script.google.com/ and ends with /exec.');
  }
  setSetting_('Scanner web app address', url);
  return scannerLinkInfo();
}

/** Menu: Change the scanner key. Every old scanner link stops working. */
function changeScannerKey() {
  requireAdmin_();
  const ui = SpreadsheetApp.getUi();
  const answer = ui.alert('Change the scanner key?',
    'Every scanner link you have shared will stop working, and each door device will need the new link. ' +
    'Do this if a phone or laptop with the link is lost.', ui.ButtonSet.YES_NO);
  if (answer !== ui.Button.YES) return false;
  PropertiesService.getScriptProperties().setProperty('scannerKey', Utilities.getUuid().replace(/-/g, ''));
  ui.alert('Scanner key changed', 'Open Project SMILE > Get the scanner link for the new link.', ui.ButtonSet.OK);
  return true;
}

function setSetting_(label, value) {
  const sheet = sheet_(SMILE.TABS.SETTINGS);
  const labels = sheet.getLastRow() > 1
    ? sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues().map(function (r) { return cleanText_(r[0]); })
    : [];
  const i = labels.indexOf(label);
  if (i === -1) {
    sheet.getRange(sheet.getLastRow() + 1, 1, 1, 2).setValues([[label, value]]);
  } else {
    sheet.getRange(i + 2, 2).setValue(value);
  }
}

// ===== Cards.gs =====

/* QR cards. Each QR code holds only the card ID (like SM0012), so a lost card
 * gives nothing away; print a new one with the same ID.
 *
 * The codes are drawn here, on Google's side, by the QR library bundled with
 * this script (no outside service sees the IDs), as small GIF images. */

/** Menu: Print QR cards. */
function showCardsDialog() {
  requireAdmin_();
  const html = htmlFile_('Cards').setWidth(980).setHeight(720);
  SpreadsheetApp.getUi().showModalDialog(html, 'Print QR cards');
}

/** Cards dialog: who can have a card. */
function cardsList() {
  requireAdmin_();
  const classes = readClasses_();
  return {
    centres: centresOf_(classes),
    people: readPeople_()
      .filter(function (p) { return p.active; })
      .map(function (p) {
        return { id: p.id, name: p.name, role: p.role, centres: p.centres, addedOn: p.addedOn };
      }),
  };
}

/** Cards dialog: the printable page for the chosen IDs. */
function cardsHtml(ids) {
  requireAdmin_();
  if (!Array.isArray(ids) || !ids.length) throw new Error('Tick at least one person.');
  const wanted = {};
  ids.forEach(function (id) { wanted[String(id).toUpperCase()] = true; });
  const people = readPeople_().filter(function (p) { return wanted[p.id]; });
  return cardsPage_(people, readSettings_());
}

/** A QR code as a GIF data URL. cellSize is pixels per square. */
function qrDataUrl_(text, cellSize) {
  // Type 0 picks the smallest size that fits; 'M' survives a little wear and tear.
  const qr = qrcode(0, 'M');
  qr.addData(String(text));
  qr.make();
  return qr.createDataURL(cellSize || 8, 4);
}

/**
 * A complete printable page: credit-card sized cards (85.6 x 54 mm), ten to
 * an A4 sheet, with light cut lines. Works on its own when downloaded.
 */
function cardsPage_(people, settings) {
  const cards = people.map(function (p) {
    return '<div class="card">' +
      '<img class="qr" alt="QR code for card ' + escapeHtml_(p.id) + '" src="' + qrDataUrl_(p.id, 8) + '">' +
      '<div class="info">' +
      '<div class="prog">' + escapeHtml_(settings.programme) + '</div>' +
      (settings.namesOnCards ? '<div class="name">' + escapeHtml_(p.name) + '</div>' : '') +
      '<div class="id">' + escapeHtml_(p.id) + '</div>' +
      '<div class="hint">Scan at the door to check in</div>' +
      '</div></div>';
  }).join('\n');
  return '<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8">' +
    '<title>' + escapeHtml_(settings.programme) + ' cards</title>' +
    '<style>' +
    '@page { size: A4 portrait; margin: 8mm; }' +
    'body { margin: 0; font-family: Arial, Helvetica, sans-serif; color: #111; background: #fff; }' +
    '.sheet { display: grid; grid-template-columns: repeat(2, 85.6mm); grid-auto-rows: 54mm; gap: 2mm 6mm; justify-content: center; }' +
    '.card { box-sizing: border-box; width: 85.6mm; height: 54mm; border: 0.3mm dashed #999; border-radius: 3mm;' +
    ' display: flex; align-items: center; gap: 4mm; padding: 4mm; break-inside: avoid; page-break-inside: avoid; }' +
    '.qr { width: 36mm; height: 36mm; image-rendering: pixelated; flex: none; }' +
    '.info { min-width: 0; }' +
    '.prog { font-size: 9pt; font-weight: bold; text-transform: uppercase; letter-spacing: 0.04em; color: #444; }' +
    '.name { font-size: 13pt; font-weight: bold; margin-top: 2mm; overflow-wrap: anywhere; }' +
    '.id { font-size: 15pt; font-family: "Courier New", monospace; font-weight: bold; margin-top: 2mm; letter-spacing: 0.05em; }' +
    '.hint { font-size: 8pt; color: #444; margin-top: 2mm; }' +
    '@media screen { body { padding: 16px; background: #eee; } .card { background: #fff; } }' +
    '</style></head><body><div class="sheet">\n' + cards + '\n</div></body></html>';
}

// ===== Demo.gs =====

/* Made-up test data, for demos and for trying the tool before any real
 * names go in. Every made-up row is marked "Made-up test data" so it can be
 * removed again without touching anything real. */

const DEMO_PEOPLE = [
  // [name, role, centres, pattern] pattern: 'regular', 'never' or 'stopped'
  ['Aisha Test', 'Teacher', 'Kolam CC', 'regular'],
  ['Ben Test', 'Volunteer', 'Kolam CC', 'regular'],
  ['Chitra Test', 'Volunteer', 'Kolam CC', 'regular'],
  ['Daniel Test', 'Volunteer', 'Kolam CC', 'never'],
  ['Esther Test', 'Teacher', 'PGP Hall', 'regular'],
  ['Farid Test', 'Volunteer', 'PGP Hall', 'regular'],
  ['Grace Test', 'Volunteer', 'PGP Hall, Marsiling Temple', 'regular'],
  ['Hari Test', 'Volunteer', 'PGP Hall', 'stopped'],
  ['Irene Test', 'Teacher', 'Marsiling Temple', 'regular'],
  ['Jamal Test', 'Volunteer', 'Marsiling Temple', 'regular'],
  ['Kavya Test', 'Volunteer', 'Marsiling Temple', 'regular'],
  ['Leon Test', 'Teacher', 'Mariamman Temple', 'regular'],
  ['Mei Ling Test', 'Volunteer', 'Mariamman Temple', 'regular'],
  ['Nadia Test', 'Volunteer', 'Mariamman Temple', 'regular'],
  ['Omar Test', 'Volunteer', 'Mariamman Temple', 'never'],
];

/** Rows for the Import tab: three good ones, two with deliberate mistakes and one duplicate. */
function demoImportRows_() {
  return [
    ['Farah Test', 'Volunteer', '9123 4567', 'Kolam CC', SMILE.DEMO_MARK],
    ['Gopal Test', 'teacher', '+65 8123 4567', 'PGP', SMILE.DEMO_MARK],
    ['Hui Min Test', 'Volunteer', '9123 456', 'Marsiling', SMILE.DEMO_MARK],
    ['Farah Test', 'Volunteer', '91234567', 'Kolam CC', SMILE.DEMO_MARK],
    ['Ivan Test', 'Helper', '', 'Mariamman Temple', SMILE.DEMO_MARK],
    ['Jo Test', 'Volunteer', '', 'Woodlands CC', SMILE.DEMO_MARK],
  ];
}

/** Menu: Load made-up test data. */
function loadDemoData() {
  requireAdmin_();
  const ui = SpreadsheetApp.getUi();
  const real = readPeople_().filter(function (p) { return p.notes.indexOf(SMILE.DEMO_MARK) === -1; });
  if (real.length) {
    ui.alert('Not loaded', 'People already has real names in it, so made-up data wasn\'t added. ' +
      'Made-up data is only for a sheet with no real people.', ui.ButtonSet.OK);
    return false;
  }
  const answer = ui.alert('Load made-up test data?',
    'This adds ' + DEMO_PEOPLE.length + ' made-up people and six weeks of made-up check-ins, and puts six rows in the Import tab ' +
    'so you can try an import (four of them have deliberate problems). Remove it all later with ' +
    'Project SMILE > Testing and security > Remove made-up test data.', ui.ButtonSet.OK_CANCEL);
  if (answer !== ui.Button.OK) return false;
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    loadDemoData_(new Date());
  } finally {
    lock.releaseLock();
  }
  ss_().toast('Made-up test data loaded. Look at the Dashboard and the centre tabs.', 'Project SMILE', 8);
  return true;
}

/** Menu: Remove made-up test data. */
function removeDemoData() {
  requireAdmin_();
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  let removed;
  try {
    removed = removeDemoData_();
  } finally {
    lock.releaseLock();
  }
  const ui = SpreadsheetApp.getUi();
  ui.alert('Made-up test data removed',
    'Removed ' + plural_(removed.people, 'person', 'people') + ' and ' + plural_(removed.log, 'check-in', 'check-ins') +
    '. Nothing real was touched.', ui.ButtonSet.OK);
  return removed;
}

function loadDemoData_(now) {
  const today = todayKey_(now);
  const startedOn = addDays_(today, -56);
  const peopleSheet = sheet_(SMILE.TABS.PEOPLE);
  const props = PropertiesService.getScriptProperties();
  let last = parseInt(props.getProperty('lastIdNumber') || '0', 10) || 0;
  readPeople_().forEach(function (p) { last = Math.max(last, idNumber_(p.id)); });

  const added = DEMO_PEOPLE.map(function (d) {
    last += 1;
    return { ID: formatId_(last), Name: d[0], Role: d[1], Phone: '', Centres: d[2], Status: SMILE.STATUS.ACTIVE, 'Added on': startedOn, Notes: SMILE.DEMO_MARK, pattern: d[3] };
  });
  appendObjects_(peopleSheet, readTable_(peopleSheet).headers, added);
  props.setProperty('lastIdNumber', String(last));

  // Six weeks of classes up to yesterday.
  const classes = readClasses_();
  const random = seededRandom_(20270105);
  const hows = ['Scanner', 'Scanner', 'Scanner', 'Camera', 'Photo', 'Manual'];
  const tz = Session.getScriptTimeZone();
  const rows = [];
  for (let key = addDays_(today, -42); key < today; key = addDays_(key, 1)) {
    classes.filter(function (c) { return c.weekday === weekdayOf_(key); }).forEach(function (c) {
      added.forEach(function (p) {
        if (splitList_(p.Centres).indexOf(c.centre) === -1) return;
        if (p.pattern === 'never') return;
        if (p.pattern === 'stopped' && key > addDays_(today, -28)) return;
        if (random() > (p.Role === 'Teacher' ? 0.95 : 0.8)) return;
        const minutes = 8 * 60 + 45 + Math.floor(random() * 30);
        const time = timeInZone_(key, minutes, tz);
        rows.push({
          Time: time,
          Date: key,
          Centre: c.centre,
          ID: p.ID,
          Name: p.Name,
          Role: p.Role,
          How: hows[Math.floor(random() * hows.length)],
          Device: 'Test',
          Status: SMILE.LOG_STATUS.IN,
          'Scan ref': 'test-' + key + '-' + p.ID + '-' + normKey_(c.centre),
          Received: time,
          Note: SMILE.DEMO_MARK,
        });
      });
    });
  }
  const log = sheet_(SMILE.TABS.LOG);
  appendObjects_(log, readTable_(log).headers, rows);

  const imp = sheet_(SMILE.TABS.IMPORT);
  const impHeaders = readTable_(imp).headers;
  appendObjects_(imp, impHeaders, demoImportRows_().map(function (r) {
    return { Name: r[0], Role: r[1], Phone: r[2], Centres: r[3], Notes: r[4] };
  }));

  refreshAll_();
  return { people: added.length, log: rows.length };
}

function removeDemoData_() {
  const isDemo = function (r) {
    return Object.keys(r).some(function (k) { return k !== '_row' && String(r[k]).indexOf(SMILE.DEMO_MARK) !== -1; });
  };
  const people = keepRows_(sheet_(SMILE.TABS.PEOPLE), isDemo);
  const log = keepRows_(sheet_(SMILE.TABS.LOG), isDemo);
  keepRows_(sheet_(SMILE.TABS.IMPORT), isDemo);
  keepRows_(sheet_(SMILE.TABS.REVIEW), isDemo);
  if (!readPeople_().length) PropertiesService.getScriptProperties().setProperty('lastIdNumber', '0');
  refreshAll_();
  return { people: people, log: log };
}

/** Rewrites a tab without the rows `drop` picks, in one write. Returns how many went. */
function keepRows_(sheet, drop) {
  const table = readTable_(sheet);
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  if (lastRow < 2) return 0;
  const all = sheet.getRange(2, 1, lastRow - 1, lastCol).getValues();
  const dropRows = {};
  table.rows.forEach(function (r) { if (drop(r)) dropRows[r._row] = true; });
  const kept = all.filter(function (row, i) { return !dropRows[i + 2]; });
  const removed = all.length - kept.length;
  if (!removed) return 0;
  sheet.getRange(2, 1, lastRow - 1, lastCol).clearContent();
  if (kept.length) sheet.getRange(2, 1, kept.length, lastCol).setValues(kept);
  return removed;
}

/** A Date for a given day and minutes after midnight in the script's time zone. */
function timeInZone_(key, minutes, tz) {
  // Start from UTC midnight, then correct by the zone's offset on that day.
  const utc = new Date(keyToUtc_(key).getTime() + minutes * 60000);
  const shown = Utilities.formatDate(utc, tz, 'yyyy-MM-dd HH:mm');
  const shownUtc = new Date(shown.replace(' ', 'T') + ':00Z');
  return new Date(utc.getTime() - (shownUtc.getTime() - utc.getTime()));
}

/** Small repeatable random numbers, so the made-up data is the same every time. */
function seededRandom_(seed) {
  let s = seed >>> 0;
  return function () {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ===== qrcode-generator 2.0.4 (MIT licence, see header below) =====

//---------------------------------------------------------------------
//
// QR Code Generator for JavaScript
//
// Copyright (c) 2009 Kazuhiko Arase
//
// URL: http://www.d-project.com/
//
// Licensed under the MIT license:
//  http://www.opensource.org/licenses/mit-license.php
//
// The word 'QR Code' is registered trademark of
// DENSO WAVE INCORPORATED
//  http://www.denso-wave.com/qrcode/faqpatent-e.html
//
//---------------------------------------------------------------------

var qrcode = function() {

  //---------------------------------------------------------------------
  // qrcode
  //---------------------------------------------------------------------

  /**
   * qrcode
   * @param typeNumber 1 to 40
   * @param errorCorrectionLevel 'L','M','Q','H'
   */
  var qrcode = function(typeNumber, errorCorrectionLevel) {

    var PAD0 = 0xEC;
    var PAD1 = 0x11;

    var _typeNumber = typeNumber;
    var _errorCorrectionLevel = QRErrorCorrectionLevel[errorCorrectionLevel];
    var _modules = null;
    var _moduleCount = 0;
    var _dataCache = null;
    var _dataList = [];

    var _this = {};

    var makeImpl = function(test, maskPattern) {

      _moduleCount = _typeNumber * 4 + 17;
      _modules = function(moduleCount) {
        var modules = new Array(moduleCount);
        for (var row = 0; row < moduleCount; row += 1) {
          modules[row] = new Array(moduleCount);
          for (var col = 0; col < moduleCount; col += 1) {
            modules[row][col] = null;
          }
        }
        return modules;
      }(_moduleCount);

      setupPositionProbePattern(0, 0);
      setupPositionProbePattern(_moduleCount - 7, 0);
      setupPositionProbePattern(0, _moduleCount - 7);
      setupPositionAdjustPattern();
      setupTimingPattern();
      setupTypeInfo(test, maskPattern);

      if (_typeNumber >= 7) {
        setupTypeNumber(test);
      }

      if (_dataCache == null) {
        _dataCache = createData(_typeNumber, _errorCorrectionLevel, _dataList);
      }

      mapData(_dataCache, maskPattern);
    };

    var setupPositionProbePattern = function(row, col) {

      for (var r = -1; r <= 7; r += 1) {

        if (row + r <= -1 || _moduleCount <= row + r) continue;

        for (var c = -1; c <= 7; c += 1) {

          if (col + c <= -1 || _moduleCount <= col + c) continue;

          if ( (0 <= r && r <= 6 && (c == 0 || c == 6) )
              || (0 <= c && c <= 6 && (r == 0 || r == 6) )
              || (2 <= r && r <= 4 && 2 <= c && c <= 4) ) {
            _modules[row + r][col + c] = true;
          } else {
            _modules[row + r][col + c] = false;
          }
        }
      }
    };

    var getBestMaskPattern = function() {

      var minLostPoint = 0;
      var pattern = 0;

      for (var i = 0; i < 8; i += 1) {

        makeImpl(true, i);

        var lostPoint = QRUtil.getLostPoint(_this);

        if (i == 0 || minLostPoint > lostPoint) {
          minLostPoint = lostPoint;
          pattern = i;
        }
      }

      return pattern;
    };

    var setupTimingPattern = function() {

      for (var r = 8; r < _moduleCount - 8; r += 1) {
        if (_modules[r][6] != null) {
          continue;
        }
        _modules[r][6] = (r % 2 == 0);
      }

      for (var c = 8; c < _moduleCount - 8; c += 1) {
        if (_modules[6][c] != null) {
          continue;
        }
        _modules[6][c] = (c % 2 == 0);
      }
    };

    var setupPositionAdjustPattern = function() {

      var pos = QRUtil.getPatternPosition(_typeNumber);

      for (var i = 0; i < pos.length; i += 1) {

        for (var j = 0; j < pos.length; j += 1) {

          var row = pos[i];
          var col = pos[j];

          if (_modules[row][col] != null) {
            continue;
          }

          for (var r = -2; r <= 2; r += 1) {

            for (var c = -2; c <= 2; c += 1) {

              if (r == -2 || r == 2 || c == -2 || c == 2
                  || (r == 0 && c == 0) ) {
                _modules[row + r][col + c] = true;
              } else {
                _modules[row + r][col + c] = false;
              }
            }
          }
        }
      }
    };

    var setupTypeNumber = function(test) {

      var bits = QRUtil.getBCHTypeNumber(_typeNumber);

      for (var i = 0; i < 18; i += 1) {
        var mod = (!test && ( (bits >> i) & 1) == 1);
        _modules[Math.floor(i / 3)][i % 3 + _moduleCount - 8 - 3] = mod;
      }

      for (var i = 0; i < 18; i += 1) {
        var mod = (!test && ( (bits >> i) & 1) == 1);
        _modules[i % 3 + _moduleCount - 8 - 3][Math.floor(i / 3)] = mod;
      }
    };

    var setupTypeInfo = function(test, maskPattern) {

      var data = (_errorCorrectionLevel << 3) | maskPattern;
      var bits = QRUtil.getBCHTypeInfo(data);

      // vertical
      for (var i = 0; i < 15; i += 1) {

        var mod = (!test && ( (bits >> i) & 1) == 1);

        if (i < 6) {
          _modules[i][8] = mod;
        } else if (i < 8) {
          _modules[i + 1][8] = mod;
        } else {
          _modules[_moduleCount - 15 + i][8] = mod;
        }
      }

      // horizontal
      for (var i = 0; i < 15; i += 1) {

        var mod = (!test && ( (bits >> i) & 1) == 1);

        if (i < 8) {
          _modules[8][_moduleCount - i - 1] = mod;
        } else if (i < 9) {
          _modules[8][15 - i - 1 + 1] = mod;
        } else {
          _modules[8][15 - i - 1] = mod;
        }
      }

      // fixed module
      _modules[_moduleCount - 8][8] = (!test);
    };

    var mapData = function(data, maskPattern) {

      var inc = -1;
      var row = _moduleCount - 1;
      var bitIndex = 7;
      var byteIndex = 0;
      var maskFunc = QRUtil.getMaskFunction(maskPattern);

      for (var col = _moduleCount - 1; col > 0; col -= 2) {

        if (col == 6) col -= 1;

        while (true) {

          for (var c = 0; c < 2; c += 1) {

            if (_modules[row][col - c] == null) {

              var dark = false;

              if (byteIndex < data.length) {
                dark = ( ( (data[byteIndex] >>> bitIndex) & 1) == 1);
              }

              var mask = maskFunc(row, col - c);

              if (mask) {
                dark = !dark;
              }

              _modules[row][col - c] = dark;
              bitIndex -= 1;

              if (bitIndex == -1) {
                byteIndex += 1;
                bitIndex = 7;
              }
            }
          }

          row += inc;

          if (row < 0 || _moduleCount <= row) {
            row -= inc;
            inc = -inc;
            break;
          }
        }
      }
    };

    var createBytes = function(buffer, rsBlocks) {

      var offset = 0;

      var maxDcCount = 0;
      var maxEcCount = 0;

      var dcdata = new Array(rsBlocks.length);
      var ecdata = new Array(rsBlocks.length);

      for (var r = 0; r < rsBlocks.length; r += 1) {

        var dcCount = rsBlocks[r].dataCount;
        var ecCount = rsBlocks[r].totalCount - dcCount;

        maxDcCount = Math.max(maxDcCount, dcCount);
        maxEcCount = Math.max(maxEcCount, ecCount);

        dcdata[r] = new Array(dcCount);

        for (var i = 0; i < dcdata[r].length; i += 1) {
          dcdata[r][i] = 0xff & buffer.getBuffer()[i + offset];
        }
        offset += dcCount;

        var rsPoly = QRUtil.getErrorCorrectPolynomial(ecCount);
        var rawPoly = qrPolynomial(dcdata[r], rsPoly.getLength() - 1);

        var modPoly = rawPoly.mod(rsPoly);
        ecdata[r] = new Array(rsPoly.getLength() - 1);
        for (var i = 0; i < ecdata[r].length; i += 1) {
          var modIndex = i + modPoly.getLength() - ecdata[r].length;
          ecdata[r][i] = (modIndex >= 0)? modPoly.getAt(modIndex) : 0;
        }
      }

      var totalCodeCount = 0;
      for (var i = 0; i < rsBlocks.length; i += 1) {
        totalCodeCount += rsBlocks[i].totalCount;
      }

      var data = new Array(totalCodeCount);
      var index = 0;

      for (var i = 0; i < maxDcCount; i += 1) {
        for (var r = 0; r < rsBlocks.length; r += 1) {
          if (i < dcdata[r].length) {
            data[index] = dcdata[r][i];
            index += 1;
          }
        }
      }

      for (var i = 0; i < maxEcCount; i += 1) {
        for (var r = 0; r < rsBlocks.length; r += 1) {
          if (i < ecdata[r].length) {
            data[index] = ecdata[r][i];
            index += 1;
          }
        }
      }

      return data;
    };

    var createData = function(typeNumber, errorCorrectionLevel, dataList) {

      var rsBlocks = QRRSBlock.getRSBlocks(typeNumber, errorCorrectionLevel);

      var buffer = qrBitBuffer();

      for (var i = 0; i < dataList.length; i += 1) {
        var data = dataList[i];
        buffer.put(data.getMode(), 4);
        buffer.put(data.getLength(), QRUtil.getLengthInBits(data.getMode(), typeNumber) );
        data.write(buffer);
      }

      // calc num max data.
      var totalDataCount = 0;
      for (var i = 0; i < rsBlocks.length; i += 1) {
        totalDataCount += rsBlocks[i].dataCount;
      }

      if (buffer.getLengthInBits() > totalDataCount * 8) {
        throw 'code length overflow. ('
          + buffer.getLengthInBits()
          + '>'
          + totalDataCount * 8
          + ')';
      }

      // end code
      if (buffer.getLengthInBits() + 4 <= totalDataCount * 8) {
        buffer.put(0, 4);
      }

      // padding
      while (buffer.getLengthInBits() % 8 != 0) {
        buffer.putBit(false);
      }

      // padding
      while (true) {

        if (buffer.getLengthInBits() >= totalDataCount * 8) {
          break;
        }
        buffer.put(PAD0, 8);

        if (buffer.getLengthInBits() >= totalDataCount * 8) {
          break;
        }
        buffer.put(PAD1, 8);
      }

      return createBytes(buffer, rsBlocks);
    };

    _this.addData = function(data, mode) {

      mode = mode || 'Byte';

      var newData = null;

      switch(mode) {
      case 'Numeric' :
        newData = qrNumber(data);
        break;
      case 'Alphanumeric' :
        newData = qrAlphaNum(data);
        break;
      case 'Byte' :
        newData = qr8BitByte(data);
        break;
      case 'Kanji' :
        newData = qrKanji(data);
        break;
      default :
        throw 'mode:' + mode;
      }

      _dataList.push(newData);
      _dataCache = null;
    };

    _this.isDark = function(row, col) {
      if (row < 0 || _moduleCount <= row || col < 0 || _moduleCount <= col) {
        throw row + ',' + col;
      }
      return _modules[row][col];
    };

    _this.getModuleCount = function() {
      return _moduleCount;
    };

    _this.make = function() {
      if (_typeNumber < 1) {
        var typeNumber = 1;

        for (; typeNumber < 40; typeNumber++) {
          var rsBlocks = QRRSBlock.getRSBlocks(typeNumber, _errorCorrectionLevel);
          var buffer = qrBitBuffer();

          for (var i = 0; i < _dataList.length; i++) {
            var data = _dataList[i];
            buffer.put(data.getMode(), 4);
            buffer.put(data.getLength(), QRUtil.getLengthInBits(data.getMode(), typeNumber) );
            data.write(buffer);
          }

          var totalDataCount = 0;
          for (var i = 0; i < rsBlocks.length; i++) {
            totalDataCount += rsBlocks[i].dataCount;
          }

          if (buffer.getLengthInBits() <= totalDataCount * 8) {
            break;
          }
        }

        _typeNumber = typeNumber;
      }

      makeImpl(false, getBestMaskPattern() );
    };

    _this.createTableTag = function(cellSize, margin) {

      cellSize = cellSize || 2;
      margin = (typeof margin == 'undefined')? cellSize * 4 : margin;

      var qrHtml = '';

      qrHtml += '<table style="';
      qrHtml += ' border-width: 0px; border-style: none;';
      qrHtml += ' border-collapse: collapse;';
      qrHtml += ' padding: 0px; margin: ' + margin + 'px;';
      qrHtml += '">';
      qrHtml += '<tbody>';

      for (var r = 0; r < _this.getModuleCount(); r += 1) {

        qrHtml += '<tr>';

        for (var c = 0; c < _this.getModuleCount(); c += 1) {
          qrHtml += '<td style="';
          qrHtml += ' border-width: 0px; border-style: none;';
          qrHtml += ' border-collapse: collapse;';
          qrHtml += ' padding: 0px; margin: 0px;';
          qrHtml += ' width: ' + cellSize + 'px;';
          qrHtml += ' height: ' + cellSize + 'px;';
          qrHtml += ' background-color: ';
          qrHtml += _this.isDark(r, c)? '#000000' : '#ffffff';
          qrHtml += ';';
          qrHtml += '"/>';
        }

        qrHtml += '</tr>';
      }

      qrHtml += '</tbody>';
      qrHtml += '</table>';

      return qrHtml;
    };

    _this.createSvgTag = function(cellSize, margin, alt, title) {

      var opts = {};
      if (typeof arguments[0] == 'object') {
        // Called by options.
        opts = arguments[0];
        // overwrite cellSize and margin.
        cellSize = opts.cellSize;
        margin = opts.margin;
        alt = opts.alt;
        title = opts.title;
      }

      cellSize = cellSize || 2;
      margin = (typeof margin == 'undefined')? cellSize * 4 : margin;

      // Compose alt property surrogate
      alt = (typeof alt === 'string') ? {text: alt} : alt || {};
      alt.text = alt.text || null;
      alt.id = (alt.text) ? alt.id || 'qrcode-description' : null;

      // Compose title property surrogate
      title = (typeof title === 'string') ? {text: title} : title || {};
      title.text = title.text || null;
      title.id = (title.text) ? title.id || 'qrcode-title' : null;

      var size = _this.getModuleCount() * cellSize + margin * 2;
      var c, mc, r, mr, qrSvg='', rect;

      rect = 'l' + cellSize + ',0 0,' + cellSize +
        ' -' + cellSize + ',0 0,-' + cellSize + 'z ';

      qrSvg += '<svg version="1.1" xmlns="http://www.w3.org/2000/svg"';
      qrSvg += !opts.scalable ? ' width="' + size + 'px" height="' + size + 'px"' : '';
      qrSvg += ' viewBox="0 0 ' + size + ' ' + size + '" ';
      qrSvg += ' preserveAspectRatio="xMinYMin meet"';
      qrSvg += (title.text || alt.text) ? ' role="img" aria-labelledby="' +
          escapeXml([title.id, alt.id].join(' ').trim() ) + '"' : '';
      qrSvg += '>';
      qrSvg += (title.text) ? '<title id="' + escapeXml(title.id) + '">' +
          escapeXml(title.text) + '</title>' : '';
      qrSvg += (alt.text) ? '<description id="' + escapeXml(alt.id) + '">' +
          escapeXml(alt.text) + '</description>' : '';
      qrSvg += '<rect width="100%" height="100%" fill="white" cx="0" cy="0"/>';
      qrSvg += '<path d="';

      for (r = 0; r < _this.getModuleCount(); r += 1) {
        mr = r * cellSize + margin;
        for (c = 0; c < _this.getModuleCount(); c += 1) {
          if (_this.isDark(r, c) ) {
            mc = c*cellSize+margin;
            qrSvg += 'M' + mc + ',' + mr + rect;
          }
        }
      }

      qrSvg += '" stroke="transparent" fill="black"/>';
      qrSvg += '</svg>';

      return qrSvg;
    };

    _this.createDataURL = function(cellSize, margin) {

      cellSize = cellSize || 2;
      margin = (typeof margin == 'undefined')? cellSize * 4 : margin;

      var size = _this.getModuleCount() * cellSize + margin * 2;
      var min = margin;
      var max = size - margin;

      return createDataURL(size, size, function(x, y) {
        if (min <= x && x < max && min <= y && y < max) {
          var c = Math.floor( (x - min) / cellSize);
          var r = Math.floor( (y - min) / cellSize);
          return _this.isDark(r, c)? 0 : 1;
        } else {
          return 1;
        }
      } );
    };

    _this.createImgTag = function(cellSize, margin, alt) {

      cellSize = cellSize || 2;
      margin = (typeof margin == 'undefined')? cellSize * 4 : margin;

      var size = _this.getModuleCount() * cellSize + margin * 2;

      var img = '';
      img += '<img';
      img += '\u0020src="';
      img += _this.createDataURL(cellSize, margin);
      img += '"';
      img += '\u0020width="';
      img += size;
      img += '"';
      img += '\u0020height="';
      img += size;
      img += '"';
      if (alt) {
        img += '\u0020alt="';
        img += escapeXml(alt);
        img += '"';
      }
      img += '/>';

      return img;
    };

    var escapeXml = function(s) {
      var escaped = '';
      for (var i = 0; i < s.length; i += 1) {
        var c = s.charAt(i);
        switch(c) {
        case '<': escaped += '&lt;'; break;
        case '>': escaped += '&gt;'; break;
        case '&': escaped += '&amp;'; break;
        case '"': escaped += '&quot;'; break;
        default : escaped += c; break;
        }
      }
      return escaped;
    };

    var _createHalfASCII = function(margin) {
      var cellSize = 1;
      margin = (typeof margin == 'undefined')? cellSize * 2 : margin;

      var size = _this.getModuleCount() * cellSize + margin * 2;
      var min = margin;
      var max = size - margin;

      var y, x, r1, r2, p;

      var blocks = {
        '██': '█',
        '█ ': '▀',
        ' █': '▄',
        '  ': ' '
      };

      var blocksLastLineNoMargin = {
        '██': '▀',
        '█ ': '▀',
        ' █': ' ',
        '  ': ' '
      };

      var ascii = '';
      for (y = 0; y < size; y += 2) {
        r1 = Math.floor((y - min) / cellSize);
        r2 = Math.floor((y + 1 - min) / cellSize);
        for (x = 0; x < size; x += 1) {
          p = '█';

          if (min <= x && x < max && min <= y && y < max && _this.isDark(r1, Math.floor((x - min) / cellSize))) {
            p = ' ';
          }

          if (min <= x && x < max && min <= y+1 && y+1 < max && _this.isDark(r2, Math.floor((x - min) / cellSize))) {
            p += ' ';
          }
          else {
            p += '█';
          }

          // Output 2 characters per pixel, to create full square. 1 character per pixels gives only half width of square.
          ascii += (margin < 1 && y+1 >= max) ? blocksLastLineNoMargin[p] : blocks[p];
        }

        ascii += '\n';
      }

      if (size % 2 && margin > 0) {
        return ascii.substring(0, ascii.length - size - 1) + Array(size+1).join('▀');
      }

      return ascii.substring(0, ascii.length-1);
    };

    _this.createASCII = function(cellSize, margin) {
      cellSize = cellSize || 1;

      if (cellSize < 2) {
        return _createHalfASCII(margin);
      }

      cellSize -= 1;
      margin = (typeof margin == 'undefined')? cellSize * 2 : margin;

      var size = _this.getModuleCount() * cellSize + margin * 2;
      var min = margin;
      var max = size - margin;

      var y, x, r, p;

      var white = Array(cellSize+1).join('██');
      var black = Array(cellSize+1).join('  ');

      var ascii = '';
      var line = '';
      for (y = 0; y < size; y += 1) {
        r = Math.floor( (y - min) / cellSize);
        line = '';
        for (x = 0; x < size; x += 1) {
          p = 1;

          if (min <= x && x < max && min <= y && y < max && _this.isDark(r, Math.floor((x - min) / cellSize))) {
            p = 0;
          }

          // Output 2 characters per pixel, to create full square. 1 character per pixels gives only half width of square.
          line += p ? white : black;
        }

        for (r = 0; r < cellSize; r += 1) {
          ascii += line + '\n';
        }
      }

      return ascii.substring(0, ascii.length-1);
    };

    _this.renderTo2dContext = function(context, cellSize) {
      cellSize = cellSize || 2;
      var length = _this.getModuleCount();
      for (var row = 0; row < length; row++) {
        for (var col = 0; col < length; col++) {
          context.fillStyle = _this.isDark(row, col) ? 'black' : 'white';
          context.fillRect(col * cellSize, row * cellSize, cellSize, cellSize);
        }
      }
    }

    return _this;
  };

  //---------------------------------------------------------------------
  // qrcode.stringToBytes
  //---------------------------------------------------------------------

  qrcode.stringToBytesFuncs = {
    'default' : function(s) {
      var bytes = [];
      for (var i = 0; i < s.length; i += 1) {
        var c = s.charCodeAt(i);
        bytes.push(c & 0xff);
      }
      return bytes;
    }
  };

  qrcode.stringToBytes = qrcode.stringToBytesFuncs['default'];

  //---------------------------------------------------------------------
  // qrcode.createStringToBytes
  //---------------------------------------------------------------------

  /**
   * @param unicodeData base64 string of byte array.
   * [16bit Unicode],[16bit Bytes], ...
   * @param numChars
   */
  qrcode.createStringToBytes = function(unicodeData, numChars) {

    // create conversion map.

    var unicodeMap = function() {

      var bin = base64DecodeInputStream(unicodeData);
      var read = function() {
        var b = bin.read();
        if (b == -1) throw 'eof';
        return b;
      };

      var count = 0;
      var unicodeMap = {};
      while (true) {
        var b0 = bin.read();
        if (b0 == -1) break;
        var b1 = read();
        var b2 = read();
        var b3 = read();
        var k = String.fromCharCode( (b0 << 8) | b1);
        var v = (b2 << 8) | b3;
        unicodeMap[k] = v;
        count += 1;
      }
      if (count != numChars) {
        throw count + ' != ' + numChars;
      }

      return unicodeMap;
    }();

    var unknownChar = '?'.charCodeAt(0);

    return function(s) {
      var bytes = [];
      for (var i = 0; i < s.length; i += 1) {
        var c = s.charCodeAt(i);
        if (c < 128) {
          bytes.push(c);
        } else {
          var b = unicodeMap[s.charAt(i)];
          if (typeof b == 'number') {
            if ( (b & 0xff) == b) {
              // 1byte
              bytes.push(b);
            } else {
              // 2bytes
              bytes.push(b >>> 8);
              bytes.push(b & 0xff);
            }
          } else {
            bytes.push(unknownChar);
          }
        }
      }
      return bytes;
    };
  };

  //---------------------------------------------------------------------
  // QRMode
  //---------------------------------------------------------------------

  var QRMode = {
    MODE_NUMBER :    1 << 0,
    MODE_ALPHA_NUM : 1 << 1,
    MODE_8BIT_BYTE : 1 << 2,
    MODE_KANJI :     1 << 3
  };

  //---------------------------------------------------------------------
  // QRErrorCorrectionLevel
  //---------------------------------------------------------------------

  var QRErrorCorrectionLevel = {
    L : 1,
    M : 0,
    Q : 3,
    H : 2
  };

  //---------------------------------------------------------------------
  // QRMaskPattern
  //---------------------------------------------------------------------

  var QRMaskPattern = {
    PATTERN000 : 0,
    PATTERN001 : 1,
    PATTERN010 : 2,
    PATTERN011 : 3,
    PATTERN100 : 4,
    PATTERN101 : 5,
    PATTERN110 : 6,
    PATTERN111 : 7
  };

  //---------------------------------------------------------------------
  // QRUtil
  //---------------------------------------------------------------------

  var QRUtil = function() {

    var PATTERN_POSITION_TABLE = [
      [],
      [6, 18],
      [6, 22],
      [6, 26],
      [6, 30],
      [6, 34],
      [6, 22, 38],
      [6, 24, 42],
      [6, 26, 46],
      [6, 28, 50],
      [6, 30, 54],
      [6, 32, 58],
      [6, 34, 62],
      [6, 26, 46, 66],
      [6, 26, 48, 70],
      [6, 26, 50, 74],
      [6, 30, 54, 78],
      [6, 30, 56, 82],
      [6, 30, 58, 86],
      [6, 34, 62, 90],
      [6, 28, 50, 72, 94],
      [6, 26, 50, 74, 98],
      [6, 30, 54, 78, 102],
      [6, 28, 54, 80, 106],
      [6, 32, 58, 84, 110],
      [6, 30, 58, 86, 114],
      [6, 34, 62, 90, 118],
      [6, 26, 50, 74, 98, 122],
      [6, 30, 54, 78, 102, 126],
      [6, 26, 52, 78, 104, 130],
      [6, 30, 56, 82, 108, 134],
      [6, 34, 60, 86, 112, 138],
      [6, 30, 58, 86, 114, 142],
      [6, 34, 62, 90, 118, 146],
      [6, 30, 54, 78, 102, 126, 150],
      [6, 24, 50, 76, 102, 128, 154],
      [6, 28, 54, 80, 106, 132, 158],
      [6, 32, 58, 84, 110, 136, 162],
      [6, 26, 54, 82, 110, 138, 166],
      [6, 30, 58, 86, 114, 142, 170]
    ];
    var G15 = (1 << 10) | (1 << 8) | (1 << 5) | (1 << 4) | (1 << 2) | (1 << 1) | (1 << 0);
    var G18 = (1 << 12) | (1 << 11) | (1 << 10) | (1 << 9) | (1 << 8) | (1 << 5) | (1 << 2) | (1 << 0);
    var G15_MASK = (1 << 14) | (1 << 12) | (1 << 10) | (1 << 4) | (1 << 1);

    var _this = {};

    var getBCHDigit = function(data) {
      var digit = 0;
      while (data != 0) {
        digit += 1;
        data >>>= 1;
      }
      return digit;
    };

    _this.getBCHTypeInfo = function(data) {
      var d = data << 10;
      while (getBCHDigit(d) - getBCHDigit(G15) >= 0) {
        d ^= (G15 << (getBCHDigit(d) - getBCHDigit(G15) ) );
      }
      return ( (data << 10) | d) ^ G15_MASK;
    };

    _this.getBCHTypeNumber = function(data) {
      var d = data << 12;
      while (getBCHDigit(d) - getBCHDigit(G18) >= 0) {
        d ^= (G18 << (getBCHDigit(d) - getBCHDigit(G18) ) );
      }
      return (data << 12) | d;
    };

    _this.getPatternPosition = function(typeNumber) {
      return PATTERN_POSITION_TABLE[typeNumber - 1];
    };

    _this.getMaskFunction = function(maskPattern) {

      switch (maskPattern) {

      case QRMaskPattern.PATTERN000 :
        return function(i, j) { return (i + j) % 2 == 0; };
      case QRMaskPattern.PATTERN001 :
        return function(i, j) { return i % 2 == 0; };
      case QRMaskPattern.PATTERN010 :
        return function(i, j) { return j % 3 == 0; };
      case QRMaskPattern.PATTERN011 :
        return function(i, j) { return (i + j) % 3 == 0; };
      case QRMaskPattern.PATTERN100 :
        return function(i, j) { return (Math.floor(i / 2) + Math.floor(j / 3) ) % 2 == 0; };
      case QRMaskPattern.PATTERN101 :
        return function(i, j) { return (i * j) % 2 + (i * j) % 3 == 0; };
      case QRMaskPattern.PATTERN110 :
        return function(i, j) { return ( (i * j) % 2 + (i * j) % 3) % 2 == 0; };
      case QRMaskPattern.PATTERN111 :
        return function(i, j) { return ( (i * j) % 3 + (i + j) % 2) % 2 == 0; };

      default :
        throw 'bad maskPattern:' + maskPattern;
      }
    };

    _this.getErrorCorrectPolynomial = function(errorCorrectLength) {
      var a = qrPolynomial([1], 0);
      for (var i = 0; i < errorCorrectLength; i += 1) {
        a = a.multiply(qrPolynomial([1, QRMath.gexp(i)], 0) );
      }
      return a;
    };

    _this.getLengthInBits = function(mode, type) {

      if (1 <= type && type < 10) {

        // 1 - 9

        switch(mode) {
        case QRMode.MODE_NUMBER    : return 10;
        case QRMode.MODE_ALPHA_NUM : return 9;
        case QRMode.MODE_8BIT_BYTE : return 8;
        case QRMode.MODE_KANJI     : return 8;
        default :
          throw 'mode:' + mode;
        }

      } else if (type < 27) {

        // 10 - 26

        switch(mode) {
        case QRMode.MODE_NUMBER    : return 12;
        case QRMode.MODE_ALPHA_NUM : return 11;
        case QRMode.MODE_8BIT_BYTE : return 16;
        case QRMode.MODE_KANJI     : return 10;
        default :
          throw 'mode:' + mode;
        }

      } else if (type < 41) {

        // 27 - 40

        switch(mode) {
        case QRMode.MODE_NUMBER    : return 14;
        case QRMode.MODE_ALPHA_NUM : return 13;
        case QRMode.MODE_8BIT_BYTE : return 16;
        case QRMode.MODE_KANJI     : return 12;
        default :
          throw 'mode:' + mode;
        }

      } else {
        throw 'type:' + type;
      }
    };

    _this.getLostPoint = function(qrcode) {

      var moduleCount = qrcode.getModuleCount();

      var lostPoint = 0;

      // LEVEL1

      for (var row = 0; row < moduleCount; row += 1) {
        for (var col = 0; col < moduleCount; col += 1) {

          var sameCount = 0;
          var dark = qrcode.isDark(row, col);

          for (var r = -1; r <= 1; r += 1) {

            if (row + r < 0 || moduleCount <= row + r) {
              continue;
            }

            for (var c = -1; c <= 1; c += 1) {

              if (col + c < 0 || moduleCount <= col + c) {
                continue;
              }

              if (r == 0 && c == 0) {
                continue;
              }

              if (dark == qrcode.isDark(row + r, col + c) ) {
                sameCount += 1;
              }
            }
          }

          if (sameCount > 5) {
            lostPoint += (3 + sameCount - 5);
          }
        }
      };

      // LEVEL2

      for (var row = 0; row < moduleCount - 1; row += 1) {
        for (var col = 0; col < moduleCount - 1; col += 1) {
          var count = 0;
          if (qrcode.isDark(row, col) ) count += 1;
          if (qrcode.isDark(row + 1, col) ) count += 1;
          if (qrcode.isDark(row, col + 1) ) count += 1;
          if (qrcode.isDark(row + 1, col + 1) ) count += 1;
          if (count == 0 || count == 4) {
            lostPoint += 3;
          }
        }
      }

      // LEVEL3

      for (var row = 0; row < moduleCount; row += 1) {
        for (var col = 0; col < moduleCount - 6; col += 1) {
          if (qrcode.isDark(row, col)
              && !qrcode.isDark(row, col + 1)
              &&  qrcode.isDark(row, col + 2)
              &&  qrcode.isDark(row, col + 3)
              &&  qrcode.isDark(row, col + 4)
              && !qrcode.isDark(row, col + 5)
              &&  qrcode.isDark(row, col + 6) ) {
            lostPoint += 40;
          }
        }
      }

      for (var col = 0; col < moduleCount; col += 1) {
        for (var row = 0; row < moduleCount - 6; row += 1) {
          if (qrcode.isDark(row, col)
              && !qrcode.isDark(row + 1, col)
              &&  qrcode.isDark(row + 2, col)
              &&  qrcode.isDark(row + 3, col)
              &&  qrcode.isDark(row + 4, col)
              && !qrcode.isDark(row + 5, col)
              &&  qrcode.isDark(row + 6, col) ) {
            lostPoint += 40;
          }
        }
      }

      // LEVEL4

      var darkCount = 0;

      for (var col = 0; col < moduleCount; col += 1) {
        for (var row = 0; row < moduleCount; row += 1) {
          if (qrcode.isDark(row, col) ) {
            darkCount += 1;
          }
        }
      }

      var ratio = Math.abs(100 * darkCount / moduleCount / moduleCount - 50) / 5;
      lostPoint += ratio * 10;

      return lostPoint;
    };

    return _this;
  }();

  //---------------------------------------------------------------------
  // QRMath
  //---------------------------------------------------------------------

  var QRMath = function() {

    var EXP_TABLE = new Array(256);
    var LOG_TABLE = new Array(256);

    // initialize tables
    for (var i = 0; i < 8; i += 1) {
      EXP_TABLE[i] = 1 << i;
    }
    for (var i = 8; i < 256; i += 1) {
      EXP_TABLE[i] = EXP_TABLE[i - 4]
        ^ EXP_TABLE[i - 5]
        ^ EXP_TABLE[i - 6]
        ^ EXP_TABLE[i - 8];
    }
    for (var i = 0; i < 255; i += 1) {
      LOG_TABLE[EXP_TABLE[i] ] = i;
    }

    var _this = {};

    _this.glog = function(n) {

      if (n < 1) {
        throw 'glog(' + n + ')';
      }

      return LOG_TABLE[n];
    };

    _this.gexp = function(n) {

      while (n < 0) {
        n += 255;
      }

      while (n >= 256) {
        n -= 255;
      }

      return EXP_TABLE[n];
    };

    return _this;
  }();

  //---------------------------------------------------------------------
  // qrPolynomial
  //---------------------------------------------------------------------

  function qrPolynomial(num, shift) {

    if (typeof num.length == 'undefined') {
      throw num.length + '/' + shift;
    }

    var _num = function() {
      var offset = 0;
      while (offset < num.length && num[offset] == 0) {
        offset += 1;
      }
      var _num = new Array(num.length - offset + shift);
      for (var i = 0; i < num.length - offset; i += 1) {
        _num[i] = num[i + offset];
      }
      return _num;
    }();

    var _this = {};

    _this.getAt = function(index) {
      return _num[index];
    };

    _this.getLength = function() {
      return _num.length;
    };

    _this.multiply = function(e) {

      var num = new Array(_this.getLength() + e.getLength() - 1);

      for (var i = 0; i < _this.getLength(); i += 1) {
        for (var j = 0; j < e.getLength(); j += 1) {
          num[i + j] ^= QRMath.gexp(QRMath.glog(_this.getAt(i) ) + QRMath.glog(e.getAt(j) ) );
        }
      }

      return qrPolynomial(num, 0);
    };

    _this.mod = function(e) {

      if (_this.getLength() - e.getLength() < 0) {
        return _this;
      }

      var ratio = QRMath.glog(_this.getAt(0) ) - QRMath.glog(e.getAt(0) );

      var num = new Array(_this.getLength() );
      for (var i = 0; i < _this.getLength(); i += 1) {
        num[i] = _this.getAt(i);
      }

      for (var i = 0; i < e.getLength(); i += 1) {
        num[i] ^= QRMath.gexp(QRMath.glog(e.getAt(i) ) + ratio);
      }

      // recursive call
      return qrPolynomial(num, 0).mod(e);
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // QRRSBlock
  //---------------------------------------------------------------------

  var QRRSBlock = function() {

    var RS_BLOCK_TABLE = [

      // L
      // M
      // Q
      // H

      // 1
      [1, 26, 19],
      [1, 26, 16],
      [1, 26, 13],
      [1, 26, 9],

      // 2
      [1, 44, 34],
      [1, 44, 28],
      [1, 44, 22],
      [1, 44, 16],

      // 3
      [1, 70, 55],
      [1, 70, 44],
      [2, 35, 17],
      [2, 35, 13],

      // 4
      [1, 100, 80],
      [2, 50, 32],
      [2, 50, 24],
      [4, 25, 9],

      // 5
      [1, 134, 108],
      [2, 67, 43],
      [2, 33, 15, 2, 34, 16],
      [2, 33, 11, 2, 34, 12],

      // 6
      [2, 86, 68],
      [4, 43, 27],
      [4, 43, 19],
      [4, 43, 15],

      // 7
      [2, 98, 78],
      [4, 49, 31],
      [2, 32, 14, 4, 33, 15],
      [4, 39, 13, 1, 40, 14],

      // 8
      [2, 121, 97],
      [2, 60, 38, 2, 61, 39],
      [4, 40, 18, 2, 41, 19],
      [4, 40, 14, 2, 41, 15],

      // 9
      [2, 146, 116],
      [3, 58, 36, 2, 59, 37],
      [4, 36, 16, 4, 37, 17],
      [4, 36, 12, 4, 37, 13],

      // 10
      [2, 86, 68, 2, 87, 69],
      [4, 69, 43, 1, 70, 44],
      [6, 43, 19, 2, 44, 20],
      [6, 43, 15, 2, 44, 16],

      // 11
      [4, 101, 81],
      [1, 80, 50, 4, 81, 51],
      [4, 50, 22, 4, 51, 23],
      [3, 36, 12, 8, 37, 13],

      // 12
      [2, 116, 92, 2, 117, 93],
      [6, 58, 36, 2, 59, 37],
      [4, 46, 20, 6, 47, 21],
      [7, 42, 14, 4, 43, 15],

      // 13
      [4, 133, 107],
      [8, 59, 37, 1, 60, 38],
      [8, 44, 20, 4, 45, 21],
      [12, 33, 11, 4, 34, 12],

      // 14
      [3, 145, 115, 1, 146, 116],
      [4, 64, 40, 5, 65, 41],
      [11, 36, 16, 5, 37, 17],
      [11, 36, 12, 5, 37, 13],

      // 15
      [5, 109, 87, 1, 110, 88],
      [5, 65, 41, 5, 66, 42],
      [5, 54, 24, 7, 55, 25],
      [11, 36, 12, 7, 37, 13],

      // 16
      [5, 122, 98, 1, 123, 99],
      [7, 73, 45, 3, 74, 46],
      [15, 43, 19, 2, 44, 20],
      [3, 45, 15, 13, 46, 16],

      // 17
      [1, 135, 107, 5, 136, 108],
      [10, 74, 46, 1, 75, 47],
      [1, 50, 22, 15, 51, 23],
      [2, 42, 14, 17, 43, 15],

      // 18
      [5, 150, 120, 1, 151, 121],
      [9, 69, 43, 4, 70, 44],
      [17, 50, 22, 1, 51, 23],
      [2, 42, 14, 19, 43, 15],

      // 19
      [3, 141, 113, 4, 142, 114],
      [3, 70, 44, 11, 71, 45],
      [17, 47, 21, 4, 48, 22],
      [9, 39, 13, 16, 40, 14],

      // 20
      [3, 135, 107, 5, 136, 108],
      [3, 67, 41, 13, 68, 42],
      [15, 54, 24, 5, 55, 25],
      [15, 43, 15, 10, 44, 16],

      // 21
      [4, 144, 116, 4, 145, 117],
      [17, 68, 42],
      [17, 50, 22, 6, 51, 23],
      [19, 46, 16, 6, 47, 17],

      // 22
      [2, 139, 111, 7, 140, 112],
      [17, 74, 46],
      [7, 54, 24, 16, 55, 25],
      [34, 37, 13],

      // 23
      [4, 151, 121, 5, 152, 122],
      [4, 75, 47, 14, 76, 48],
      [11, 54, 24, 14, 55, 25],
      [16, 45, 15, 14, 46, 16],

      // 24
      [6, 147, 117, 4, 148, 118],
      [6, 73, 45, 14, 74, 46],
      [11, 54, 24, 16, 55, 25],
      [30, 46, 16, 2, 47, 17],

      // 25
      [8, 132, 106, 4, 133, 107],
      [8, 75, 47, 13, 76, 48],
      [7, 54, 24, 22, 55, 25],
      [22, 45, 15, 13, 46, 16],

      // 26
      [10, 142, 114, 2, 143, 115],
      [19, 74, 46, 4, 75, 47],
      [28, 50, 22, 6, 51, 23],
      [33, 46, 16, 4, 47, 17],

      // 27
      [8, 152, 122, 4, 153, 123],
      [22, 73, 45, 3, 74, 46],
      [8, 53, 23, 26, 54, 24],
      [12, 45, 15, 28, 46, 16],

      // 28
      [3, 147, 117, 10, 148, 118],
      [3, 73, 45, 23, 74, 46],
      [4, 54, 24, 31, 55, 25],
      [11, 45, 15, 31, 46, 16],

      // 29
      [7, 146, 116, 7, 147, 117],
      [21, 73, 45, 7, 74, 46],
      [1, 53, 23, 37, 54, 24],
      [19, 45, 15, 26, 46, 16],

      // 30
      [5, 145, 115, 10, 146, 116],
      [19, 75, 47, 10, 76, 48],
      [15, 54, 24, 25, 55, 25],
      [23, 45, 15, 25, 46, 16],

      // 31
      [13, 145, 115, 3, 146, 116],
      [2, 74, 46, 29, 75, 47],
      [42, 54, 24, 1, 55, 25],
      [23, 45, 15, 28, 46, 16],

      // 32
      [17, 145, 115],
      [10, 74, 46, 23, 75, 47],
      [10, 54, 24, 35, 55, 25],
      [19, 45, 15, 35, 46, 16],

      // 33
      [17, 145, 115, 1, 146, 116],
      [14, 74, 46, 21, 75, 47],
      [29, 54, 24, 19, 55, 25],
      [11, 45, 15, 46, 46, 16],

      // 34
      [13, 145, 115, 6, 146, 116],
      [14, 74, 46, 23, 75, 47],
      [44, 54, 24, 7, 55, 25],
      [59, 46, 16, 1, 47, 17],

      // 35
      [12, 151, 121, 7, 152, 122],
      [12, 75, 47, 26, 76, 48],
      [39, 54, 24, 14, 55, 25],
      [22, 45, 15, 41, 46, 16],

      // 36
      [6, 151, 121, 14, 152, 122],
      [6, 75, 47, 34, 76, 48],
      [46, 54, 24, 10, 55, 25],
      [2, 45, 15, 64, 46, 16],

      // 37
      [17, 152, 122, 4, 153, 123],
      [29, 74, 46, 14, 75, 47],
      [49, 54, 24, 10, 55, 25],
      [24, 45, 15, 46, 46, 16],

      // 38
      [4, 152, 122, 18, 153, 123],
      [13, 74, 46, 32, 75, 47],
      [48, 54, 24, 14, 55, 25],
      [42, 45, 15, 32, 46, 16],

      // 39
      [20, 147, 117, 4, 148, 118],
      [40, 75, 47, 7, 76, 48],
      [43, 54, 24, 22, 55, 25],
      [10, 45, 15, 67, 46, 16],

      // 40
      [19, 148, 118, 6, 149, 119],
      [18, 75, 47, 31, 76, 48],
      [34, 54, 24, 34, 55, 25],
      [20, 45, 15, 61, 46, 16]
    ];

    var qrRSBlock = function(totalCount, dataCount) {
      var _this = {};
      _this.totalCount = totalCount;
      _this.dataCount = dataCount;
      return _this;
    };

    var _this = {};

    var getRsBlockTable = function(typeNumber, errorCorrectionLevel) {

      switch(errorCorrectionLevel) {
      case QRErrorCorrectionLevel.L :
        return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 0];
      case QRErrorCorrectionLevel.M :
        return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 1];
      case QRErrorCorrectionLevel.Q :
        return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 2];
      case QRErrorCorrectionLevel.H :
        return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 3];
      default :
        return undefined;
      }
    };

    _this.getRSBlocks = function(typeNumber, errorCorrectionLevel) {

      var rsBlock = getRsBlockTable(typeNumber, errorCorrectionLevel);

      if (typeof rsBlock == 'undefined') {
        throw 'bad rs block @ typeNumber:' + typeNumber +
            '/errorCorrectionLevel:' + errorCorrectionLevel;
      }

      var length = rsBlock.length / 3;

      var list = [];

      for (var i = 0; i < length; i += 1) {

        var count = rsBlock[i * 3 + 0];
        var totalCount = rsBlock[i * 3 + 1];
        var dataCount = rsBlock[i * 3 + 2];

        for (var j = 0; j < count; j += 1) {
          list.push(qrRSBlock(totalCount, dataCount) );
        }
      }

      return list;
    };

    return _this;
  }();

  //---------------------------------------------------------------------
  // qrBitBuffer
  //---------------------------------------------------------------------

  var qrBitBuffer = function() {

    var _buffer = [];
    var _length = 0;

    var _this = {};

    _this.getBuffer = function() {
      return _buffer;
    };

    _this.getAt = function(index) {
      var bufIndex = Math.floor(index / 8);
      return ( (_buffer[bufIndex] >>> (7 - index % 8) ) & 1) == 1;
    };

    _this.put = function(num, length) {
      for (var i = 0; i < length; i += 1) {
        _this.putBit( ( (num >>> (length - i - 1) ) & 1) == 1);
      }
    };

    _this.getLengthInBits = function() {
      return _length;
    };

    _this.putBit = function(bit) {

      var bufIndex = Math.floor(_length / 8);
      if (_buffer.length <= bufIndex) {
        _buffer.push(0);
      }

      if (bit) {
        _buffer[bufIndex] |= (0x80 >>> (_length % 8) );
      }

      _length += 1;
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // qrNumber
  //---------------------------------------------------------------------

  var qrNumber = function(data) {

    var _mode = QRMode.MODE_NUMBER;
    var _data = data;

    var _this = {};

    _this.getMode = function() {
      return _mode;
    };

    _this.getLength = function(buffer) {
      return _data.length;
    };

    _this.write = function(buffer) {

      var data = _data;

      var i = 0;

      while (i + 2 < data.length) {
        buffer.put(strToNum(data.substring(i, i + 3) ), 10);
        i += 3;
      }

      if (i < data.length) {
        if (data.length - i == 1) {
          buffer.put(strToNum(data.substring(i, i + 1) ), 4);
        } else if (data.length - i == 2) {
          buffer.put(strToNum(data.substring(i, i + 2) ), 7);
        }
      }
    };

    var strToNum = function(s) {
      var num = 0;
      for (var i = 0; i < s.length; i += 1) {
        num = num * 10 + chatToNum(s.charAt(i) );
      }
      return num;
    };

    var chatToNum = function(c) {
      if ('0' <= c && c <= '9') {
        return c.charCodeAt(0) - '0'.charCodeAt(0);
      }
      throw 'illegal char :' + c;
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // qrAlphaNum
  //---------------------------------------------------------------------

  var qrAlphaNum = function(data) {

    var _mode = QRMode.MODE_ALPHA_NUM;
    var _data = data;

    var _this = {};

    _this.getMode = function() {
      return _mode;
    };

    _this.getLength = function(buffer) {
      return _data.length;
    };

    _this.write = function(buffer) {

      var s = _data;

      var i = 0;

      while (i + 1 < s.length) {
        buffer.put(
          getCode(s.charAt(i) ) * 45 +
          getCode(s.charAt(i + 1) ), 11);
        i += 2;
      }

      if (i < s.length) {
        buffer.put(getCode(s.charAt(i) ), 6);
      }
    };

    var getCode = function(c) {

      if ('0' <= c && c <= '9') {
        return c.charCodeAt(0) - '0'.charCodeAt(0);
      } else if ('A' <= c && c <= 'Z') {
        return c.charCodeAt(0) - 'A'.charCodeAt(0) + 10;
      } else {
        switch (c) {
        case ' ' : return 36;
        case '$' : return 37;
        case '%' : return 38;
        case '*' : return 39;
        case '+' : return 40;
        case '-' : return 41;
        case '.' : return 42;
        case '/' : return 43;
        case ':' : return 44;
        default :
          throw 'illegal char :' + c;
        }
      }
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // qr8BitByte
  //---------------------------------------------------------------------

  var qr8BitByte = function(data) {

    var _mode = QRMode.MODE_8BIT_BYTE;
    var _data = data;
    var _bytes = qrcode.stringToBytes(data);

    var _this = {};

    _this.getMode = function() {
      return _mode;
    };

    _this.getLength = function(buffer) {
      return _bytes.length;
    };

    _this.write = function(buffer) {
      for (var i = 0; i < _bytes.length; i += 1) {
        buffer.put(_bytes[i], 8);
      }
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // qrKanji
  //---------------------------------------------------------------------

  var qrKanji = function(data) {

    var _mode = QRMode.MODE_KANJI;
    var _data = data;

    var stringToBytes = qrcode.stringToBytesFuncs['SJIS'];
    if (!stringToBytes) {
      throw 'sjis not supported.';
    }
    !function(c, code) {
      // self test for sjis support.
      var test = stringToBytes(c);
      if (test.length != 2 || ( (test[0] << 8) | test[1]) != code) {
        throw 'sjis not supported.';
      }
    }('\u53cb', 0x9746);

    var _bytes = stringToBytes(data);

    var _this = {};

    _this.getMode = function() {
      return _mode;
    };

    _this.getLength = function(buffer) {
      return ~~(_bytes.length / 2);
    };

    _this.write = function(buffer) {

      var data = _bytes;

      var i = 0;

      while (i + 1 < data.length) {

        var c = ( (0xff & data[i]) << 8) | (0xff & data[i + 1]);

        if (0x8140 <= c && c <= 0x9FFC) {
          c -= 0x8140;
        } else if (0xE040 <= c && c <= 0xEBBF) {
          c -= 0xC140;
        } else {
          throw 'illegal char at ' + (i + 1) + '/' + c;
        }

        c = ( (c >>> 8) & 0xff) * 0xC0 + (c & 0xff);

        buffer.put(c, 13);

        i += 2;
      }

      if (i < data.length) {
        throw 'illegal char at ' + (i + 1);
      }
    };

    return _this;
  };

  //=====================================================================
  // GIF Support etc.
  //

  //---------------------------------------------------------------------
  // byteArrayOutputStream
  //---------------------------------------------------------------------

  var byteArrayOutputStream = function() {

    var _bytes = [];

    var _this = {};

    _this.writeByte = function(b) {
      _bytes.push(b & 0xff);
    };

    _this.writeShort = function(i) {
      _this.writeByte(i);
      _this.writeByte(i >>> 8);
    };

    _this.writeBytes = function(b, off, len) {
      off = off || 0;
      len = len || b.length;
      for (var i = 0; i < len; i += 1) {
        _this.writeByte(b[i + off]);
      }
    };

    _this.writeString = function(s) {
      for (var i = 0; i < s.length; i += 1) {
        _this.writeByte(s.charCodeAt(i) );
      }
    };

    _this.toByteArray = function() {
      return _bytes;
    };

    _this.toString = function() {
      var s = '';
      s += '[';
      for (var i = 0; i < _bytes.length; i += 1) {
        if (i > 0) {
          s += ',';
        }
        s += _bytes[i];
      }
      s += ']';
      return s;
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // base64EncodeOutputStream
  //---------------------------------------------------------------------

  var base64EncodeOutputStream = function() {

    var _buffer = 0;
    var _buflen = 0;
    var _length = 0;
    var _base64 = '';

    var _this = {};

    var writeEncoded = function(b) {
      _base64 += String.fromCharCode(encode(b & 0x3f) );
    };

    var encode = function(n) {
      if (n < 0) {
        // error.
      } else if (n < 26) {
        return 0x41 + n;
      } else if (n < 52) {
        return 0x61 + (n - 26);
      } else if (n < 62) {
        return 0x30 + (n - 52);
      } else if (n == 62) {
        return 0x2b;
      } else if (n == 63) {
        return 0x2f;
      }
      throw 'n:' + n;
    };

    _this.writeByte = function(n) {

      _buffer = (_buffer << 8) | (n & 0xff);
      _buflen += 8;
      _length += 1;

      while (_buflen >= 6) {
        writeEncoded(_buffer >>> (_buflen - 6) );
        _buflen -= 6;
      }
    };

    _this.flush = function() {

      if (_buflen > 0) {
        writeEncoded(_buffer << (6 - _buflen) );
        _buffer = 0;
        _buflen = 0;
      }

      if (_length % 3 != 0) {
        // padding
        var padlen = 3 - _length % 3;
        for (var i = 0; i < padlen; i += 1) {
          _base64 += '=';
        }
      }
    };

    _this.toString = function() {
      return _base64;
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // base64DecodeInputStream
  //---------------------------------------------------------------------

  var base64DecodeInputStream = function(str) {

    var _str = str;
    var _pos = 0;
    var _buffer = 0;
    var _buflen = 0;

    var _this = {};

    _this.read = function() {

      while (_buflen < 8) {

        if (_pos >= _str.length) {
          if (_buflen == 0) {
            return -1;
          }
          throw 'unexpected end of file./' + _buflen;
        }

        var c = _str.charAt(_pos);
        _pos += 1;

        if (c == '=') {
          _buflen = 0;
          return -1;
        } else if (c.match(/^\s$/) ) {
          // ignore if whitespace.
          continue;
        }

        _buffer = (_buffer << 6) | decode(c.charCodeAt(0) );
        _buflen += 6;
      }

      var n = (_buffer >>> (_buflen - 8) ) & 0xff;
      _buflen -= 8;
      return n;
    };

    var decode = function(c) {
      if (0x41 <= c && c <= 0x5a) {
        return c - 0x41;
      } else if (0x61 <= c && c <= 0x7a) {
        return c - 0x61 + 26;
      } else if (0x30 <= c && c <= 0x39) {
        return c - 0x30 + 52;
      } else if (c == 0x2b) {
        return 62;
      } else if (c == 0x2f) {
        return 63;
      } else {
        throw 'c:' + c;
      }
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // gifImage (B/W)
  //---------------------------------------------------------------------

  var gifImage = function(width, height) {

    var _width = width;
    var _height = height;
    var _data = new Array(width * height);

    var _this = {};

    _this.setPixel = function(x, y, pixel) {
      _data[y * _width + x] = pixel;
    };

    _this.write = function(out) {

      //---------------------------------
      // GIF Signature

      out.writeString('GIF87a');

      //---------------------------------
      // Screen Descriptor

      out.writeShort(_width);
      out.writeShort(_height);

      out.writeByte(0x80); // 2bit
      out.writeByte(0);
      out.writeByte(0);

      //---------------------------------
      // Global Color Map

      // black
      out.writeByte(0x00);
      out.writeByte(0x00);
      out.writeByte(0x00);

      // white
      out.writeByte(0xff);
      out.writeByte(0xff);
      out.writeByte(0xff);

      //---------------------------------
      // Image Descriptor

      out.writeString(',');
      out.writeShort(0);
      out.writeShort(0);
      out.writeShort(_width);
      out.writeShort(_height);
      out.writeByte(0);

      //---------------------------------
      // Local Color Map

      //---------------------------------
      // Raster Data

      var lzwMinCodeSize = 2;
      var raster = getLZWRaster(lzwMinCodeSize);

      out.writeByte(lzwMinCodeSize);

      var offset = 0;

      while (raster.length - offset > 255) {
        out.writeByte(255);
        out.writeBytes(raster, offset, 255);
        offset += 255;
      }

      out.writeByte(raster.length - offset);
      out.writeBytes(raster, offset, raster.length - offset);
      out.writeByte(0x00);

      //---------------------------------
      // GIF Terminator
      out.writeString(';');
    };

    var bitOutputStream = function(out) {

      var _out = out;
      var _bitLength = 0;
      var _bitBuffer = 0;

      var _this = {};

      _this.write = function(data, length) {

        if ( (data >>> length) != 0) {
          throw 'length over';
        }

        while (_bitLength + length >= 8) {
          _out.writeByte(0xff & ( (data << _bitLength) | _bitBuffer) );
          length -= (8 - _bitLength);
          data >>>= (8 - _bitLength);
          _bitBuffer = 0;
          _bitLength = 0;
        }

        _bitBuffer = (data << _bitLength) | _bitBuffer;
        _bitLength = _bitLength + length;
      };

      _this.flush = function() {
        if (_bitLength > 0) {
          _out.writeByte(_bitBuffer);
        }
      };

      return _this;
    };

    var getLZWRaster = function(lzwMinCodeSize) {

      var clearCode = 1 << lzwMinCodeSize;
      var endCode = (1 << lzwMinCodeSize) + 1;
      var bitLength = lzwMinCodeSize + 1;

      // Setup LZWTable
      var table = lzwTable();

      for (var i = 0; i < clearCode; i += 1) {
        table.add(String.fromCharCode(i) );
      }
      table.add(String.fromCharCode(clearCode) );
      table.add(String.fromCharCode(endCode) );

      var byteOut = byteArrayOutputStream();
      var bitOut = bitOutputStream(byteOut);

      // clear code
      bitOut.write(clearCode, bitLength);

      var dataIndex = 0;

      var s = String.fromCharCode(_data[dataIndex]);
      dataIndex += 1;

      while (dataIndex < _data.length) {

        var c = String.fromCharCode(_data[dataIndex]);
        dataIndex += 1;

        if (table.contains(s + c) ) {

          s = s + c;

        } else {

          bitOut.write(table.indexOf(s), bitLength);

          if (table.size() < 0xfff) {

            if (table.size() == (1 << bitLength) ) {
              bitLength += 1;
            }

            table.add(s + c);
          }

          s = c;
        }
      }

      bitOut.write(table.indexOf(s), bitLength);

      // end code
      bitOut.write(endCode, bitLength);

      bitOut.flush();

      return byteOut.toByteArray();
    };

    var lzwTable = function() {

      var _map = {};
      var _size = 0;

      var _this = {};

      _this.add = function(key) {
        if (_this.contains(key) ) {
          throw 'dup key:' + key;
        }
        _map[key] = _size;
        _size += 1;
      };

      _this.size = function() {
        return _size;
      };

      _this.indexOf = function(key) {
        return _map[key];
      };

      _this.contains = function(key) {
        return typeof _map[key] != 'undefined';
      };

      return _this;
    };

    return _this;
  };

  var createDataURL = function(width, height, getPixel) {
    var gif = gifImage(width, height);
    for (var y = 0; y < height; y += 1) {
      for (var x = 0; x < width; x += 1) {
        gif.setPixel(x, y, getPixel(x, y) );
      }
    }

    var b = byteArrayOutputStream();
    gif.write(b);

    var base64 = base64EncodeOutputStream();
    var bytes = b.toByteArray();
    for (var i = 0; i < bytes.length; i += 1) {
      base64.writeByte(bytes[i]);
    }
    base64.flush();

    return 'data:image/gif;base64,' + base64;
  };

  //---------------------------------------------------------------------
  // returns qrcode function.

  return qrcode;
}();

// multibyte support
!function() {

  qrcode.stringToBytesFuncs['UTF-8'] = function(s) {
    // http://stackoverflow.com/questions/18729405/how-to-convert-utf8-string-to-byte-array
    function toUTF8Array(str) {
      var utf8 = [];
      for (var i=0; i < str.length; i++) {
        var charcode = str.charCodeAt(i);
        if (charcode < 0x80) utf8.push(charcode);
        else if (charcode < 0x800) {
          utf8.push(0xc0 | (charcode >> 6),
              0x80 | (charcode & 0x3f));
        }
        else if (charcode < 0xd800 || charcode >= 0xe000) {
          utf8.push(0xe0 | (charcode >> 12),
              0x80 | ((charcode>>6) & 0x3f),
              0x80 | (charcode & 0x3f));
        }
        // surrogate pair
        else {
          i++;
          // UTF-16 encodes 0x10000-0x10FFFF by
          // subtracting 0x10000 and splitting the
          // 20 bits of 0x0-0xFFFFF into two halves
          charcode = 0x10000 + (((charcode & 0x3ff)<<10)
            | (str.charCodeAt(i) & 0x3ff));
          utf8.push(0xf0 | (charcode >>18),
              0x80 | ((charcode>>12) & 0x3f),
              0x80 | ((charcode>>6) & 0x3f),
              0x80 | (charcode & 0x3f));
        }
      }
      return utf8;
    }
    return toUTF8Array(s);
  };

}();

(function (factory) {
  if (typeof define === 'function' && define.amd) {
      define([], factory);
  } else if (typeof exports === 'object') {
      module.exports = factory();
  }
}(function () {
    return qrcode;
}));
