// Runs the built Code.gs against the fake Apps Script in fake-gas.mjs.
// node --test test/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGas } from './fake-gas.mjs';

// Monday 11 January 2027, 9am in Singapore: a Kolam CC class day.
const MONDAY = '2027-01-11T09:00:00+08:00';

function setup(now = MONDAY) {
  const gas = createGas({ now, quiet: true });
  gas.run('setUp');
  gas.state.alerts.length = 0;
  return gas;
}

function paste(gas, rows) {
  const sheet = gas.sheet('Import');
  sheet.getRange(2, 1, rows.length, 5).setValues(rows.map((r) => [...r, ...Array(5 - r.length).fill('')]));
}

/** Values made inside the script come from another JavaScript realm; compare them as plain data. */
const plain = (v) => JSON.parse(JSON.stringify(v));

function key(gas) {
  return gas.state.props.get('scannerKey');
}

function scan(gas, id, extra = {}) {
  const op = { type: 'in', ref: extra.ref || 'ref-' + Math.random().toString(16).slice(2), id, centre: 'Kolam CC', time: Date.parse(MONDAY), how: 'Scanner', device: 'Test', ...extra };
  return gas.run('apiSync', key(gas), [op]).results[0];
}

function importPilot(gas) {
  paste(gas, [
    ['Tan Ah Teck (made up)', 'Teacher', '9123 4567', 'Kolam CC'],
    ['Siti Made-up', 'volunteers', '+65 8123 4568', 'kolam'],
    ['Ravi Made-up', 'Volunteer', '6123-4569', 'PGP, Marsiling'],
  ]);
  return gas.run('importPastedList');
}

// ------------------------------------------------------------------ setup

test('setup builds every tab, the triggers and a scanner key, and is safe to run again', () => {
  const gas = setup();
  const names = gas.ss.getSheets().map((s) => s.getName());
  assert.deepEqual(names, ['Dashboard', 'Kolam CC', 'PGP Hall', 'Marsiling Temple', 'Mariamman Temple', 'People', 'Import', 'Check these', 'Log', 'Classes', 'Settings']);
  assert.deepEqual(gas.sheet('People').dump()[0], ['ID', 'Name', 'Role', 'Phone', 'Centres', 'Status', 'Added on', 'Notes']);
  assert.equal(gas.table('Classes').length, 5);
  assert.equal(gas.table('Settings').find((r) => r.Setting === 'Manager emails').Value, 'admin@example.org');
  assert.deepEqual(gas.state.triggers.map((t) => t.fn).sort(), ['smileHourly', 'smileWeeklyEmail']);
  assert.equal(gas.state.triggers.find((t) => t.fn === 'smileWeeklyEmail').weekDay, 'MONDAY');
  assert.match(key(gas), /^[0-9a-f]{32}$/);
  assert.equal(gas.ss.getSpreadsheetTimeZone(), 'Asia/Singapore');

  // Running it again keeps data and doesn't double anything.
  importPilot(gas);
  const firstKey = key(gas);
  gas.run('setUp');
  assert.equal(gas.table('People').length, 3);
  assert.equal(gas.table('Classes').length, 5);
  assert.equal(gas.table('Settings').length, 9);
  assert.equal(gas.state.triggers.length, 2);
  assert.equal(key(gas), firstKey);
});

test('every menu item calls a function that exists and is not private', () => {
  const gas = setup();
  gas.run('onOpen');
  const items = [];
  const walk = (menu) => menu.items.forEach((i) => (i.sub ? walk(i.sub) : i.fn && items.push(i.fn)));
  gas.state.menus.forEach(walk);
  assert.ok(items.length >= 10);
  for (const fn of items) {
    assert.equal(typeof gas.context[fn], 'function', fn + ' is missing');
    assert.ok(!fn.endsWith('_'), fn + ' is private, so the menu cannot call it');
  }
});

// ------------------------------------------------------------------ import

test('import adds good rows with new IDs, tidies phones and centres, and sets aside mistakes with a reason', () => {
  const gas = setup();
  paste(gas, [
    ['Tan Ah Teck (made up)', 'Teacher', '9123 4567', 'Kolam CC'],
    ['Siti Made-up', 'volunteers', '+65 8123 4568', 'kolam'],
    ['Ravi Made-up', 'Volunteer', '6123-4569', 'PGP, Marsiling'],
    ['Short Phone', 'Volunteer', '9123 456', 'Kolam CC'],
    ['Tan Ah Teck (made up)', 'Volunteer', '91234567', 'Kolam CC'],
    ['No Role', '', '', 'Kolam CC'],
    ['Wrong Role', 'Helper', '', 'Kolam CC'],
    ['Wrong Centre', 'Volunteer', '', 'Woodlands CC'],
    ['', 'Volunteer', '9123 4570', 'Kolam CC'],
    ['Odd Start', 'Volunteer', '1234 5678', 'Kolam CC'],
    ['Ambiguous', 'Volunteer', '', 'Mar'],
  ]);
  const result = gas.run('importPastedList');
  assert.equal(result.added.length, 3);

  const people = gas.table('People');
  assert.deepEqual(people.map((p) => p.ID), ['SM0001', 'SM0002', 'SM0003']);
  assert.deepEqual(people.map((p) => p.Phone), ['9123 4567', '8123 4568', '6123 4569']);
  assert.deepEqual(people.map((p) => p.Role), ['Teacher', 'Volunteer', 'Volunteer']);
  assert.deepEqual(people.map((p) => p.Centres), ['Kolam CC', 'Kolam CC', 'PGP Hall, Marsiling Temple']);
  assert.ok(people.every((p) => p.Status === 'Active' && p['Added on'] === '2027-01-11'));

  const review = gas.table('Check these');
  const why = Object.fromEntries(review.map((r) => [r.Name || '(blank)', r['Why it was set aside']]));
  assert.match(why['Short Phone'], /7 digits; it should have 8 \(too short\)/);
  assert.match(why['Tan Ah Teck (made up)'], /duplicate of row 2 of what you pasted: same name and phone/);
  assert.match(why['No Role'], /role is blank/);
  assert.match(why['Wrong Role'], /"Helper" isn't a role/);
  assert.match(why['Wrong Centre'], /"Woodlands CC" isn't a centre/);
  assert.match(why['(blank)'], /name is blank/);
  assert.match(why['Odd Start'], /should start with 3, 6, 8 or 9/);
  assert.match(why.Ambiguous, /did you mean Marsiling Temple or Mariamman Temple/);
  assert.ok(review.every((r) => r['Add anyway?'] === false));
  // What the admin typed is kept, so they can see the mistake.
  assert.equal(review.find((r) => r.Name === 'Short Phone').Phone, '9123 456');

  // The Import tab is emptied, headings kept.
  assert.equal(gas.sheet('Import').getLastRow(), 1);
  assert.match(gas.state.alerts.at(-1).message, /Added 3 people .*8 rows look like a duplicate or a mistake/s);
});

test('ticked rows are added only once their mistakes are fixed; duplicates can be added anyway', () => {
  const gas = setup();
  importPilot(gas);
  paste(gas, [
    ['Tan Ah Teck (made up)', 'Volunteer', '', 'PGP Hall'],
    ['Short Phone', 'Volunteer', '9123 456', 'Kolam CC'],
  ]);
  gas.run('importPastedList');
  const review = gas.sheet('Check these');
  // Tick both, without fixing the phone.
  review.getRange(2, 1, 2, 1).setValues([[true], [true]]);
  let result = gas.run('addTickedRows');
  assert.equal(result.added.length, 1);
  assert.equal(result.stillWrong.length, 1);
  let rows = gas.table('Check these');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].Name, 'Short Phone');
  assert.equal(rows[0]['Add anyway?'], false);
  assert.match(rows[0]['Why it was set aside'], /too short/);

  // Fix the phone and tick again.
  review.getRange(2, 5).setValue('9123 4560');
  review.getRange(2, 1).setValue(true);
  result = gas.run('addTickedRows');
  assert.equal(result.added.length, 1);
  assert.equal(gas.table('Check these').length, 0);
  assert.deepEqual(gas.table('People').map((p) => p.ID), ['SM0001', 'SM0002', 'SM0003', 'SM0004', 'SM0005']);
});

test('an ID is never given out twice, even after a person is deleted', () => {
  const gas = setup();
  importPilot(gas);
  gas.sheet('People').deleteRow(4); // SM0003
  paste(gas, [['New Person Made-up', 'Volunteer', '', 'Kolam CC']]);
  gas.run('importPastedList');
  assert.deepEqual(gas.table('People').map((p) => p.ID), ['SM0001', 'SM0002', 'SM0004']);
});

// ------------------------------------------------------------------ check-in

test('a scan checks someone in once per centre per day, and a resent scan only counts once', () => {
  const gas = setup();
  importPilot(gas);
  const first = scan(gas, 'SM0001', { ref: 'a1' });
  assert.equal(first.status, 'ok');
  assert.equal(first.name, 'Tan Ah Teck (made up)');
  assert.equal(first.time, '9:00');

  // The same scan sent again (the Wi-Fi dropped before the answer came back).
  assert.equal(scan(gas, 'SM0001', { ref: 'a1' }).status, 'ok');
  // A second scan of the same card.
  const again = scan(gas, 'sm0001', { ref: 'a2' });
  assert.equal(again.status, 'already');
  assert.match(again.message, /Already checked in at 9:00/);

  const log = gas.table('Log');
  assert.equal(log.length, 1);
  assert.equal(log[0].ID, 'SM0001');
  assert.equal(log[0].Date, '2027-01-11');
  assert.equal(log[0].Centre, 'Kolam CC');
  assert.equal(log[0].How, 'Scanner');
  assert.equal(log[0].Status, 'In');
  assert.equal(log[0].Note, '');

  // Same person at another centre the same day is a separate check-in.
  assert.equal(scan(gas, 'SM0001', { centre: 'PGP Hall' }).status, 'ok');
  assert.match(gas.table('Log')[1].Note, /Not a usual class day/);
});

test('unknown cards, bad codes and a missing centre are refused without writing to the Log', () => {
  const gas = setup();
  importPilot(gas);
  assert.equal(scan(gas, 'SM0999').status, 'unknown');
  assert.equal(scan(gas, 'hello').status, 'invalid');
  assert.equal(scan(gas, 'SM0001', { centre: 'Nowhere' }).status, 'invalid');
  assert.equal(scan(gas, 'SM0001', { centre: '' }).status, 'invalid');
  assert.equal(gas.table('Log').length, 0);
});

test('scans sent late keep their own time; impossible times are replaced and noted', () => {
  const gas = setup();
  importPilot(gas);
  // Scanned last Monday while offline, sent today.
  const lastMonday = Date.parse('2027-01-04T09:05:00+08:00');
  assert.equal(scan(gas, 'SM0001', { time: lastMonday }).status, 'ok');
  // A phone whose clock is a day ahead.
  assert.equal(scan(gas, 'SM0002', { time: Date.parse(MONDAY) + 86400000 }).status, 'ok');
  const log = gas.table('Log');
  assert.equal(log[0].Date, '2027-01-04');
  assert.equal(log[0].Note, '');
  assert.equal(log[1].Date, '2027-01-11');
  assert.match(log[1].Note, /device clock was ahead/);
});

test('undo cancels a check-in, keeps the row, and lets the person check in again', () => {
  const gas = setup();
  importPilot(gas);
  scan(gas, 'SM0001', { ref: 'u1' });
  const undo = gas.run('apiSync', key(gas), [{ type: 'undo', ref: 'u1' }]).results[0];
  assert.equal(undo.status, 'undone');
  assert.equal(gas.table('Log')[0].Status, 'Undone');
  assert.equal(scan(gas, 'SM0001', { ref: 'u2' }).status, 'ok');
  // Check-in and undo in the same batch (both queued while offline).
  const res = gas.run('apiSync', key(gas), [
    { type: 'in', ref: 'u3', id: 'SM0002', centre: 'Kolam CC', time: Date.parse(MONDAY), how: 'Manual' },
    { type: 'undo', ref: 'u3' },
  ]).results;
  assert.deepEqual(plain(res.map((r) => r.status)), ['ok', 'undone']);
  const log = gas.table('Log');
  assert.deepEqual(log.map((r) => [r.ID, r.Status]), [['SM0001', 'Undone'], ['SM0001', 'In'], ['SM0002', 'Undone']]);
});

test('an inactive person can still check in, with a note', () => {
  const gas = setup();
  importPilot(gas);
  gas.sheet('People').getRange(2, 6).setValue('Inactive');
  assert.equal(scan(gas, 'SM0001').status, 'ok');
  assert.match(gas.table('Log')[0].Note, /inactive/);
});

// ------------------------------------------------------------------ the web app and security

test('the scanner key guards the web app and every scanner call', () => {
  const gas = setup();
  importPilot(gas);
  gas.asVisitor();
  const page = gas.run('doGet', { parameter: { key: key(gas) } });
  assert.match(page.getContent(), /<title>Project SMILE check-in<\/title>/);
  assert.equal(page.meta.viewport, 'width=device-width, initial-scale=1');
  assert.match(page.getContent(), /function jsQR|jsQR/);
  const wrong = gas.run('doGet', { parameter: { key: 'nope' } });
  assert.match(wrong.getContent(), /isn't complete/);
  assert.doesNotMatch(wrong.getContent(), /jsQR/);

  assert.throws(() => gas.run('apiBootstrap', 'nope'), /out of date/);
  assert.throws(() => gas.run('apiSync', '', []), /out of date/);
  assert.throws(() => gas.run('apiBootstrap', undefined), /out of date/);

  const boot = gas.run('apiBootstrap', key(gas));
  assert.deepEqual(plain(boot.centres.map((c) => c.name)), ['Kolam CC', 'PGP Hall', 'Marsiling Temple', 'Mariamman Temple']);
  assert.deepEqual(plain(boot.centres[1].weekdays), [3, 4]);
  assert.equal(boot.people.length, 3);
  // Names and IDs only: no phone numbers leave the sheet.
  assert.deepEqual(Object.keys(boot.people[0]).sort(), ['id', 'name', 'role']);
  assert.ok(!JSON.stringify(boot).includes('9123'));
});

test('the standalone page talks through doPost, and errors come back as JSON', () => {
  const gas = setup();
  importPilot(gas);
  gas.asVisitor();
  const post = (body) => JSON.parse(gas.run('doPost', { postData: { contents: JSON.stringify(body) } }).getContent());
  assert.equal(post({ fn: 'apiBootstrap', args: [key(gas)] }).result.people.length, 3);
  const synced = post({ fn: 'apiSync', args: [key(gas), [{ type: 'in', ref: 'p1', id: 'SM0002', centre: 'Kolam CC', time: Date.parse(MONDAY), how: 'Camera' }]] });
  assert.equal(synced.result.results[0].status, 'ok');
  assert.match(post({ fn: 'apiSync', args: ['bad', []] }).error, /out of date/);
  assert.match(post({ fn: 'importPastedList', args: [] }).error, /Unknown request/);
  assert.match(post({ fn: 'setUp' }).error, /Unknown request/);
  assert.match(JSON.parse(gas.run('doPost', { postData: { contents: 'not json' } }).getContent()).error, /JSON|Unexpected/);
});

test('a visitor to the web app cannot run any admin function', () => {
  const gas = setup();
  importPilot(gas);
  gas.asVisitor();
  const adminOnly = ['setUp', 'importPastedList', 'addTickedRows', 'showCardsDialog', 'cardsList', 'showScannerLinkDialog',
    'scannerLinkInfo', 'refreshAttendanceNow', 'sendWeeklyEmailNow', 'smileWeeklyEmail', 'smileHourly', 'loadDemoData',
    'removeDemoData', 'changeScannerKey'];
  for (const fn of adminOnly) {
    assert.throws(() => gas.run(fn), /Only people who can edit/, fn + ' should be admin-only');
  }
  assert.throws(() => gas.run('cardsHtml', ['SM0001']), /Only people who can edit/);
  assert.throws(() => gas.run('saveWebAppAddress', 'https://script.google.com/macros/s/x/exec'), /Only people who can edit/);
  // A visitor signed in to some other Google account is still a visitor.
  gas.state.activeUser = 'someone@else.example';
  assert.throws(() => gas.run('importPastedList'), /Only people who can edit/);
  // A faked edit event does nothing.
  assert.doesNotThrow(() => gas.run('onEdit', { range: { getRow: () => 2, getColumn: () => 2 } }));
  assert.equal(gas.state.mail.length, 0);
});

test('the timed triggers run when Google runs them, even if the user\'s email is hidden there', () => {
  const gas = setup();
  importPilot(gas);
  const weekly = gas.state.triggers.find((t) => t.fn === 'smileWeeklyEmail');
  const hourly = gas.state.triggers.find((t) => t.fn === 'smileHourly');
  // Inside a trigger Google might not show the email: only the trigger's own ID lets it through.
  gas.state.activeUser = '';
  gas.run('smileHourly', { triggerUid: hourly.uid, authMode: 'FULL' });
  gas.run('smileWeeklyEmail', { triggerUid: weekly.uid, authMode: 'FULL' });
  assert.equal(gas.state.mail.length, 1);
  // A made-up trigger ID from a web app visitor is refused.
  assert.throws(() => gas.run('smileWeeklyEmail', { triggerUid: '12345' }), /Only people who can edit/);
  assert.throws(() => gas.run('smileHourly', { triggerUid: 'nope' }), /Only people who can edit/);
  // Run from the editor by the admin, with no event.
  gas.asAdmin();
  gas.run('smileHourly');
});

test('every public function is either a scanner call, a web app entry point or admin-only', () => {
  const gas = setup();
  // Script functions only: not built-ins like Date.
  const publicFns = Object.keys(gas.context).filter((k) => typeof gas.context[k] === 'function' && !k.endsWith('_') && /^[a-z]/.test(k));
  assert.ok(publicFns.length > 20);
  const scanner = ['apiBootstrap', 'apiSync', 'apiRefreshCentre', 'doGet', 'doPost', 'onOpen', 'onEdit', 'qrcode'];
  gas.asVisitor();
  for (const fn of publicFns) {
    if (scanner.includes(fn)) continue;
    assert.throws(() => gas.run(fn), /Only people who can edit/, fn + ' is public but not admin-only');
  }
});

// ------------------------------------------------------------------ attendance tabs

test('a centre tab has names down the side and class dates across the top, and fills itself in', () => {
  const gas = setup();
  importPilot(gas);
  scan(gas, 'SM0001');
  scan(gas, 'SM0002', { time: Date.parse('2027-01-04T09:01:00+08:00') });
  // Ravi is based at PGP Hall but helped at Kolam CC on a Saturday make-up class.
  scan(gas, 'SM0003', { time: Date.parse('2027-01-09T10:00:00+08:00') });
  gas.run('apiRefreshCentre', key(gas), 'Kolam CC');
  const rows = gas.sheet('Kolam CC').dump();
  assert.equal(rows[0][0], 'Kolam CC: attendance');
  assert.equal(rows[1][1], 'This month');
  assert.match(rows[2][0], /Showing January 2027/);
  assert.match(rows[2][0], /\* = not a usual class day/);
  assert.deepEqual(rows[4].slice(0, 9), ['Name', 'Role', 'ID', 'Mon 4 Jan', 'Sat 9 Jan *', 'Mon 11 Jan', 'Mon 18 Jan', 'Mon 25 Jan', 'Total']);
  const byName = Object.fromEntries(rows.slice(5).map((r) => [r[0], r]));
  assert.deepEqual(byName['Tan Ah Teck (made up)'].slice(1, 9), ['Teacher', 'SM0001', '', '', '✓', '', '', 1]);
  assert.deepEqual(byName['Siti Made-up'].slice(3, 9), ['✓', '', '', '', '', 1]);
  assert.deepEqual(byName['Ravi Made-up'].slice(3, 9), ['', '✓', '', '', '', 1]);
  // Future classes have no total yet.
  assert.deepEqual(byName['Checked in'].slice(3, 9), [1, 1, 1, '', '', 3]);
  // Teachers first.
  assert.equal(rows[5][0], 'Tan Ah Teck (made up)');
});

test('choosing another month on a centre tab shows that month', () => {
  const gas = setup();
  importPilot(gas);
  scan(gas, 'SM0001', { time: Date.parse('2026-12-28T09:00:00+08:00') });
  const sheet = gas.sheet('Kolam CC');
  sheet.getRange(2, 2).setValue('Dec 2026');
  assert.equal(sheet.getRange(2, 2).getValue(), 'Dec 2026', 'the month picker is plain text, so Sheets keeps it as typed');
  gas.run('onEdit', { range: sheet.getRange(2, 2) });
  const rows = sheet.dump();
  assert.match(rows[2][0], /Showing December 2026/);
  assert.deepEqual(rows[4].slice(3, 8), ['Mon 7 Dec', 'Mon 14 Dec', 'Mon 21 Dec', 'Mon 28 Dec', 'Total']);
  // Sheets may still turn the month into a date; that works too.
  sheet.getRange(2, 2).setNumberFormat('General');
  sheet.getRange(2, 2).setValue('Nov 2026');
  assert.equal(typeof sheet.getRange(2, 2).getValue(), 'object');
  gas.run('onEdit', { range: sheet.getRange(2, 2) });
  assert.match(sheet.dump()[2][0], /Showing November 2026/);
});

test('a Log date that Sheets turned into a real date still counts', () => {
  const gas = setup();
  importPilot(gas);
  scan(gas, 'SM0001');
  const log = gas.sheet('Log');
  log.getRange(2, 2).setNumberFormat('General');
  log.getRange(2, 2).setValue('2027-01-11');
  assert.equal(typeof log.getRange(2, 2).getValue(), 'object');
  gas.run('refreshAttendanceNow');
  const row = gas.sheet('Kolam CC').dump().find((r) => r[0] === 'Tan Ah Teck (made up)');
  assert.equal(row[4], '✓');
});

// ------------------------------------------------------------------ the Monday email and Dashboard

test('the Monday email has last week\'s numbers and who hasn\'t been seen in three weeks', () => {
  const gas = setup();
  gas.state.alertAnswer = 'OK';
  gas.run('loadDemoData');
  gas.run('smileWeeklyEmail');
  assert.equal(gas.state.mail.length, 1);
  const mail = gas.state.mail[0];
  assert.equal(mail.to, 'admin@example.org');
  assert.equal(mail.subject, 'Project SMILE: attendance for the week of 4 Jan 2027');
  assert.equal(mail.name, 'Project SMILE');
  for (const s of ['Kolam CC, Mon 4 Jan', 'PGP Hall, Wed 6 Jan', 'PGP Hall, Thu 7 Jan', 'Marsiling Temple, Wed 6 Jan', 'Mariamman Temple, Fri 8 Jan']) {
    assert.ok(mail.body.includes(s), 'missing ' + s);
  }
  assert.match(mail.body, /Daniel Test \(Volunteer, Kolam CC\): last seen Never \(added 16 Nov 2026\)/);
  assert.match(mail.body, /Omar Test/);
  assert.match(mail.body, /Hari Test \(Volunteer, PGP Hall\): last seen \d+ Dec 2026/);
  assert.doesNotMatch(mail.body, /Aisha Test/);
  assert.match(mail.htmlBody, /<table/);
  assert.match(mail.htmlBody, /https:\/\/docs\.google\.com\/spreadsheets/);

  // The trigger firing twice sends once.
  gas.run('smileWeeklyEmail');
  assert.equal(gas.state.mail.length, 1);
  // The menu item always sends (to check what it looks like).
  gas.run('sendWeeklyEmailNow');
  assert.equal(gas.state.mail.length, 2);
});

test('the Monday email goes to every manager listed and not when there is none', () => {
  const gas = setup();
  const settings = gas.sheet('Settings');
  const row = gas.table('Settings').findIndex((r) => r.Setting === 'Manager emails') + 2;
  settings.getRange(row, 2).setValue('one@example.org; two@example.org, not-an-email');
  gas.run('sendWeeklyEmailNow');
  assert.equal(gas.state.mail[0].to, 'one@example.org,two@example.org');
  settings.getRange(row, 2).setValue('');
  const result = gas.run('sendWeeklyEmailNow');
  assert.equal(result.sent, false);
  assert.equal(gas.state.mail.length, 1);
});

test('names and notes in the email are escaped', () => {
  const gas = setup();
  paste(gas, [['<b>Bold</b> & Co', 'Volunteer', '', 'Kolam CC']]);
  gas.run('importPastedList');
  gas.setNow('2027-02-15T09:00:00+08:00');
  gas.run('sendWeeklyEmailNow');
  const html = gas.state.mail[0].htmlBody;
  assert.ok(html.includes('&lt;b&gt;Bold&lt;/b&gt; &amp; Co'));
  assert.ok(!html.includes('<b>Bold</b>'));
});

// ------------------------------------------------------------------ cards and the scanner link

test('HTML files typed in as "Scanner.html" still work, and a missing one says how to add it', () => {
  const gas = createGas({ now: MONDAY, quiet: true, htmlNameSuffix: '.html' });
  gas.run('setUp');
  gas.asVisitor();
  const page = gas.run('doGet', { parameter: { key: key(gas) } });
  assert.match(page.getContent(), /<title>Project SMILE check-in<\/title>/);
  gas.asAdmin();
  gas.run('showCardsDialog');
  gas.run('showScannerLinkDialog');
  assert.equal(gas.state.dialogs.length, 2);

  const missing = createGas({ now: MONDAY, quiet: true, missingHtml: ['Cards'] });
  missing.run('setUp');
  assert.throws(() => missing.run('showCardsDialog'), /The Cards file is missing\. In Apps Script, click \+ > HTML, call it Cards/);
});

test('cards hold only the ID in the QR code, with the name printed if Settings says so', () => {
  const gas = setup();
  importPilot(gas);
  const html = gas.run('cardsHtml', ['SM0001', 'SM0003']);
  assert.equal((html.match(/class="card"/g) || []).length, 2);
  assert.equal((html.match(/src="data:image\/gif;base64,/g) || []).length, 2);
  assert.ok(html.includes('Tan Ah Teck (made up)'));
  assert.ok(!html.includes('9123'));
  // The QR library encodes exactly the ID.
  const qr = gas.eval(`(function () { const q = qrcode(0, 'M'); q.addData('SM0001'); q.make(); return q.getModuleCount(); })()`);
  assert.equal(qr, 21);
  // Names off.
  const row = gas.table('Settings').findIndex((r) => r.Setting === 'Show names on cards') + 2;
  gas.sheet('Settings').getRange(row, 2).setValue('No');
  assert.ok(!gas.run('cardsHtml', ['SM0001']).includes('Tan Ah Teck'));
  assert.throws(() => gas.run('cardsHtml', []), /Tick at least one/);
});

test('the scanner link needs the web app address, and includes the key', () => {
  const gas = setup();
  assert.equal(gas.run('scannerLinkInfo').link, '');
  assert.throws(() => gas.run('saveWebAppAddress', 'https://evil.example/exec'), /doesn't look like a web app address/);
  const info = gas.run('saveWebAppAddress', 'https://script.google.com/macros/s/AKfyTEST/exec');
  assert.equal(info.link, 'https://script.google.com/macros/s/AKfyTEST/exec?key=' + key(gas));
  assert.match(info.linkQr, /^data:image\/gif;base64,/);
  assert.equal(info.standalone, '');
  const row = gas.table('Settings').findIndex((r) => r.Setting === 'Standalone scanner address') + 2;
  gas.sheet('Settings').getRange(row, 2).setValue('https://example.github.io/smile/');
  assert.equal(gas.run('scannerLinkInfo').standalone,
    'https://example.github.io/smile/#api=' + encodeURIComponent('https://script.google.com/macros/s/AKfyTEST/exec') + '&key=' + key(gas));

  // Changing the key stops the old link.
  const old = key(gas);
  gas.state.alertAnswer = 'YES';
  gas.run('changeScannerKey');
  assert.notEqual(key(gas), old);
  assert.throws(() => gas.run('apiBootstrap', old), /out of date/);
});

test('the scanner link uses only the address pasted from Deploy, never a guessed one', () => {
  // ScriptApp.getService().getUrl() can name the test deployment, which phones can't open.
  const gas = createGas({ now: MONDAY, quiet: true, webAppUrl: 'https://script.google.com/macros/s/HEAD/exec' });
  gas.run('setUp');
  assert.equal(gas.run('scannerLinkInfo').link, '');
  const info = gas.run('saveWebAppAddress', 'https://script.google.com/macros/s/PASTED/exec');
  assert.match(info.link, /PASTED\/exec\?key=/);
  assert.throws(() => gas.run('saveWebAppAddress', 'https://script.google.com/macros/s/PASTED/dev'), /ends with \/exec/);
});

// ------------------------------------------------------------------ made-up data

test('made-up data loads only into an empty sheet and comes out again without touching real rows', () => {
  const gas = setup();
  gas.state.alertAnswer = 'OK';
  assert.equal(gas.run('loadDemoData'), true);
  assert.equal(gas.table('People').length, 15);
  assert.ok(gas.table('Log').length > 50);
  assert.equal(gas.table('Import').length, 6);

  // Try the import with the made-up rows.
  const result = gas.run('importPastedList');
  assert.equal(result.added.length, 2);
  assert.equal(result.flagged.length, 4);

  // A real check-in for a made-up person, and a real person added later.
  paste(gas, [['Real Person Made-up', 'Volunteer', '', 'Kolam CC']]);
  gas.run('importPastedList');
  const removed = gas.run('removeDemoData');
  assert.equal(removed.people, 17);
  assert.deepEqual(gas.table('People').map((p) => p.Name), ['Real Person Made-up']);
  assert.equal(gas.table('Log').length, 0);
  assert.equal(gas.table('Check these').length, 0);
  assert.equal(gas.table('Import').length, 0);

  // Real people now: made-up data is refused.
  assert.equal(gas.run('loadDemoData'), false);
  assert.match(gas.state.alerts.at(-1).message, /real names/);
});

test('when the last person goes, IDs start again from SM0001', () => {
  const gas = setup();
  gas.state.alertAnswer = 'OK';
  gas.run('loadDemoData');
  gas.run('removeDemoData');
  importPilot(gas);
  assert.equal(gas.table('People')[0].ID, 'SM0001');
});

// ------------------------------------------------------------------ pure helpers

test('phone numbers: Singapore rules by default, other lengths from Settings', () => {
  const gas = setup();
  const check = (v, digits = 8, cc = '65') => JSON.parse(gas.eval(`JSON.stringify(normalisePhone_(${JSON.stringify(v)}, { phoneDigits: ${digits}, countryCode: '${cc}' }))`));
  assert.equal(check('+65 9123 4567').display, '9123 4567');
  assert.equal(check('6591234567').display, '9123 4567');
  assert.equal(check('9123-4567 (mobile)').display, '9123 4567');
  assert.equal(check('').problem, '');
  assert.match(check('91234').problem, /5 digits/);
  assert.match(check('912345678').problem, /too long/);
  assert.match(check('call me').problem, /letters/);
  assert.equal(check('0412 345 678', 10, '61').display, '04123 45678');
});

test('date helpers work across months, years and weeks', () => {
  const gas = setup();
  const e = (x) => gas.eval(x);
  assert.equal(e("mondayOf_('2027-01-11')"), '2027-01-11');
  assert.equal(e("mondayOf_('2027-01-17')"), '2027-01-11');
  assert.equal(e("mondayOf_('2027-01-01')"), '2026-12-28');
  assert.equal(e("addMonths_('2027-01-01', -1)"), '2026-12-01');
  assert.equal(e("daysInMonth_('2028-02-01').length"), 29);
  assert.equal(e("parseWeekday_('wed')"), 3);
  assert.equal(e("parseWeekday_('Th')"), -1);
  assert.equal(e("parseMonthChoice_('This month', '2027-01-11')"), '2027-01-01');
  assert.equal(e("parseMonthChoice_('september 2026', '2027-01-11')"), '2026-09-01');
  assert.equal(e("dateKey_('5/1/2027')"), '2027-01-05');
  assert.equal(e("dateKey_('31/2/2027')"), '');
  assert.equal(e("extractId_(' sm0042\\n')"), 'SM0042');
  assert.equal(e("extractId_('https://example.com/?id=SM0042')"), 'SM0042');
  assert.equal(e("extractId_('SM42')"), '');
});
