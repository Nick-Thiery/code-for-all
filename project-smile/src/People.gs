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
