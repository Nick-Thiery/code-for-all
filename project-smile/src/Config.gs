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
