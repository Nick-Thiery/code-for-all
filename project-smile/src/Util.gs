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
