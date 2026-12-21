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
    'so you can try an import (three of them have deliberate problems). Remove it all later with ' +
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
