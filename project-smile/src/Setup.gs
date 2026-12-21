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
