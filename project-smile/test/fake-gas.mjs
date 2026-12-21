// A small in-memory stand-in for the Google Apps Script services the script
// uses, so the real Code.gs can run under Node. It copies the behaviour that
// matters for correctness:
//   - getRange outside the sheet, and setValues with the wrong shape, throw;
//   - empty cells read back as '';
//   - text that looks like a date or a number is turned into a Date or a
//     Number, unless the cell's number format is '@' (plain text), as Sheets does;
//   - only the formatting methods real Sheets has exist (a typo throws).
// It is not Google: anything this can't show (permissions, quotas, the
// sandboxed iframe) is in the README's "first real run" checklist.

import vm from 'node:vm';
import { randomUUID } from 'node:crypto';
import { buildAll } from '../scripts/build.mjs';

// ------------------------------------------------------------------ dates

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function partsInZone(date, tz) {
  const f = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    weekday: 'long', hourCycle: 'h23',
  });
  const out = {};
  for (const p of f.formatToParts(new Date(date.getTime()))) out[p.type] = p.value;
  return {
    year: +out.year, month: +out.month, day: +out.day, hour: +out.hour, minute: +out.minute, second: +out.second,
    weekday: DAYS.indexOf(out.weekday),
  };
}

/** Utilities.formatDate: the SimpleDateFormat letters the script uses. */
export function formatDate(date, tz, pattern) {
  if (!date || typeof date.getTime !== 'function' || isNaN(date.getTime())) throw new Error('Invalid argument: date');
  const p = partsInZone(date, tz);
  const two = (n) => String(n).padStart(2, '0');
  return pattern.replace(/'([^']*)'|yyyy|yy|MMMM|MMM|MM|M|dd|d|EEEE|EEE|HH|H|hh|h|mm|ss|a/g, (tok, quoted) => {
    if (quoted !== undefined) return quoted;
    switch (tok) {
      case 'yyyy': return String(p.year);
      case 'yy': return two(p.year % 100);
      case 'MMMM': return MONTHS[p.month - 1];
      case 'MMM': return MONTHS[p.month - 1].slice(0, 3);
      case 'MM': return two(p.month);
      case 'M': return String(p.month);
      case 'dd': return two(p.day);
      case 'd': return String(p.day);
      case 'EEEE': return DAYS[p.weekday];
      case 'EEE': return DAYS[p.weekday].slice(0, 3);
      case 'HH': return two(p.hour);
      case 'H': return String(p.hour);
      case 'hh': return two(p.hour % 12 || 12);
      case 'h': return String(p.hour % 12 || 12);
      case 'mm': return two(p.minute);
      case 'ss': return two(p.second);
      case 'a': return p.hour < 12 ? 'AM' : 'PM';
      default: return tok;
    }
  });
}

/** Midnight on a calendar day in a time zone, as a Date. */
function midnightIn(year, month, day, tz) {
  const guess = new Date(Date.UTC(year, month - 1, day));
  const p = partsInZone(guess, tz);
  const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return new Date(guess.getTime() - (shown - guess.getTime()));
}

// ------------------------------------------------------------------ sheets

const FORMAT_METHODS = [
  'setFontWeight', 'setFontSize', 'setBackground', 'setFontColor', 'setFontStyle', 'setWrap', 'setHorizontalAlignment',
  'setVerticalAlignment', 'setBorder', 'setFontFamily',
];

function isDate(v) {
  return Object.prototype.toString.call(v) === '[object Date]';
}

class FakeRange {
  constructor(sheet, row, col, numRows, numCols) {
    if (!(row >= 1 && col >= 1)) throw new Error('Range not found');
    if (!(numRows >= 1)) throw new Error('The number of rows in the range must be at least 1.');
    if (!(numCols >= 1)) throw new Error('The number of columns in the range must be at least 1.');
    if (row + numRows - 1 > sheet.maxRows || col + numCols - 1 > sheet.maxCols) {
      throw new Error('The coordinates of the range are outside the dimensions of the sheet.');
    }
    Object.assign(this, { sheet, row, col, numRows, numCols });
    for (const m of FORMAT_METHODS) this[m] = () => this;
  }
  getRow() { return this.row; }
  getColumn() { return this.col; }
  getNumRows() { return this.numRows; }
  getNumColumns() { return this.numCols; }
  getSheet() { return this.sheet; }
  each(fn) {
    for (let r = 0; r < this.numRows; r++) for (let c = 0; c < this.numCols; c++) fn(this.row + r, this.col + c, r, c);
  }
  getValues() {
    const out = [];
    for (let r = 0; r < this.numRows; r++) {
      const row = [];
      for (let c = 0; c < this.numCols; c++) row.push(this.sheet.get(this.row + r, this.col + c));
      out.push(row);
    }
    return out;
  }
  getValue() { return this.sheet.get(this.row, this.col); }
  getDisplayValue() { return String(this.getValue()); }
  setValues(values) {
    if (!Array.isArray(values) || values.length !== this.numRows) {
      throw new Error(`The number of rows in the data does not match the number of rows in the range. The data has ${values && values.length} but the range has ${this.numRows}.`);
    }
    values.forEach((row) => {
      if (!Array.isArray(row) || row.length !== this.numCols) {
        throw new Error(`The number of columns in the data does not match the number of columns in the range. The data has ${row && row.length} but the range has ${this.numCols}.`);
      }
    });
    this.each((r, c, i, j) => this.sheet.put(r, c, values[i][j]));
    return this;
  }
  setValue(v) {
    this.each((r, c) => this.sheet.put(r, c, v));
    return this;
  }
  clear() {
    this.each((r, c) => {
      this.sheet.put(r, c, '');
      this.sheet.formats.delete(r + ',' + c);
      this.sheet.validations.delete(r + ',' + c);
    });
    return this;
  }
  clearContent() {
    this.each((r, c) => this.sheet.put(r, c, ''));
    return this;
  }
  setNumberFormat(f) {
    this.each((r, c) => this.sheet.formats.set(r + ',' + c, f));
    return this;
  }
  getNumberFormat() { return this.sheet.formats.get(this.row + ',' + this.col) || 'General'; }
  setDataValidation(rule) {
    this.each((r, c) => this.sheet.validations.set(r + ',' + c, rule));
    return this;
  }
  getDataValidation() { return this.sheet.validations.get(this.row + ',' + this.col) || null; }
  insertCheckboxes() {
    this.each((r, c) => {
      this.sheet.validations.set(r + ',' + c, { checkbox: true });
      if (this.sheet.get(r, c) === '') this.sheet.put(r, c, false);
    });
    return this;
  }
  setNote(note) { this.sheet.notes.set(this.row + ',' + this.col, note); return this; }
  getA1Notation() { return String.fromCharCode(64 + this.col) + this.row; }
}

class FakeSheet {
  constructor(ss, name) {
    this.ss = ss;
    this.name = name;
    this.cells = new Map();
    this.formats = new Map();
    this.validations = new Map();
    this.notes = new Map();
    this.maxRows = 1000;
    this.maxCols = 26;
    this.frozenRows = 0;
    this.frozenCols = 0;
    this.protections = [];
  }
  getName() { return this.name; }
  getParent() { return this.ss; }
  getIndex() { return this.ss.sheets.indexOf(this) + 1; }
  get(r, c) {
    const v = this.cells.get(r + ',' + c);
    return v === undefined ? '' : v;
  }
  put(r, c, v) {
    if (v === null || v === undefined || v === '') {
      this.cells.delete(r + ',' + c);
      return;
    }
    if (typeof v === 'object' && !isDate(v)) throw new Error('Cannot convert an object to a cell value: ' + JSON.stringify(v));
    if (typeof v === 'string' && this.formats.get(r + ',' + c) !== '@') v = this.ss.autoConvert(v);
    this.cells.set(r + ',' + c, v);
  }
  getRange(a, b, c, d) {
    if (typeof a === 'string') {
      const m = a.match(/^([A-Z]+)(\d+)$/);
      if (!m) throw new Error('Only single-cell A1 notation is supported by the fake.');
      const col = m[1].split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
      return new FakeRange(this, +m[2], col, 1, 1);
    }
    return new FakeRange(this, a, b, c === undefined ? 1 : c, d === undefined ? 1 : d);
  }
  getDataRange() { return new FakeRange(this, 1, 1, Math.max(this.getLastRow(), 1), Math.max(this.getLastColumn(), 1)); }
  getLastRow() {
    let last = 0;
    for (const k of this.cells.keys()) last = Math.max(last, +k.split(',')[0]);
    return last;
  }
  getLastColumn() {
    let last = 0;
    for (const k of this.cells.keys()) last = Math.max(last, +k.split(',')[1]);
    return last;
  }
  getMaxRows() { return this.maxRows; }
  getMaxColumns() { return this.maxCols; }
  shiftRows(fromRow, by) {
    for (const map of [this.cells, this.formats, this.validations, this.notes]) {
      const moved = new Map();
      for (const [k, v] of map) {
        const [r, c] = k.split(',').map(Number);
        if (r >= fromRow) moved.set(r + by + ',' + c, v);
        else moved.set(k, v);
      }
      map.clear();
      for (const [k, v] of moved) map.set(k, v);
    }
  }
  insertRowsAfter(after, n) {
    if (after < 1 || after > this.maxRows) throw new Error('Those rows are out of bounds.');
    this.shiftRows(after + 1, n);
    this.maxRows += n;
    // New rows take the formatting of the row above, as in Sheets.
    for (let c = 1; c <= this.maxCols; c++) {
      const f = this.formats.get(after + ',' + c);
      const v = this.validations.get(after + ',' + c);
      for (let r = after + 1; r <= after + n; r++) {
        if (f) this.formats.set(r + ',' + c, f);
        if (v) this.validations.set(r + ',' + c, v);
      }
    }
    return this;
  }
  insertColumnsAfter(after, n) {
    if (after < 1 || after > this.maxCols) throw new Error('Those columns are out of bounds.');
    if (after !== this.maxCols) throw new Error('The fake only adds columns at the end.');
    this.maxCols += n;
    return this;
  }
  deleteRow(r) {
    if (r < 1 || r > this.maxRows) throw new Error('Those rows are out of bounds.');
    if (this.maxRows === 1) throw new Error('You can\'t delete all the rows on the sheet.');
    for (const map of [this.cells, this.formats, this.validations, this.notes]) {
      for (const k of [...map.keys()]) if (+k.split(',')[0] === r) map.delete(k);
    }
    this.shiftRows(r + 1, -1);
    this.maxRows -= 1;
    return this;
  }
  setFrozenRows(n) { this.frozenRows = n; return this; }
  setFrozenColumns(n) { this.frozenCols = n; return this; }
  getFrozenRows() { return this.frozenRows; }
  setColumnWidth() { return this; }
  setColumnWidths() { return this; }
  autoResizeColumns() { return this; }
  setTabColor() { return this; }
  protect() {
    const p = {
      description: '', warningOnly: false, unprotected: [],
      setDescription(d) { this.description = d; return this; },
      setWarningOnly(w) { this.warningOnly = w; return this; },
      setUnprotectedRanges(r) { this.unprotected = r; return this; },
      getDescription() { return this.description; },
      isWarningOnly() { return this.warningOnly; },
    };
    this.protections.push(p);
    return p;
  }
  getProtections(type) {
    if (type !== 'SHEET' && type !== 'RANGE') throw new Error('Invalid protection type');
    return type === 'SHEET' ? this.protections.slice() : [];
  }
  /** Test helper: the tab as rows of values, trimmed to the used area. */
  dump() {
    const rows = this.getLastRow();
    const cols = this.getLastColumn();
    if (!rows || !cols) return [];
    return this.getRange(1, 1, rows, cols).getValues();
  }
}

class FakeSpreadsheet {
  constructor() {
    this.sheets = [new FakeSheet(this, 'Sheet1')];
    this.tz = 'America/Los_Angeles';
    this.active = this.sheets[0];
    this.toasts = [];
  }
  getId() { return 'test-spreadsheet-id'; }
  getUrl() { return 'https://docs.google.com/spreadsheets/d/test-spreadsheet-id/edit'; }
  getName() { return 'Project SMILE (test)'; }
  getSheetByName(name) { return this.sheets.find((s) => s.name === name) || null; }
  getSheets() { return this.sheets.slice(); }
  insertSheet(name, index) {
    if (this.getSheetByName(name)) throw new Error(`A sheet with the name "${name}" already exists. Please enter another name.`);
    const s = new FakeSheet(this, name);
    if (index === undefined) this.sheets.push(s);
    else this.sheets.splice(index, 0, s);
    return s;
  }
  deleteSheet(sheet) {
    if (this.sheets.length === 1) throw new Error('You can\'t remove all the sheets in a document.');
    this.sheets = this.sheets.filter((s) => s !== sheet);
  }
  setActiveSheet(s) { this.active = s; return s; }
  getActiveSheet() { return this.active; }
  moveActiveSheet(pos) {
    this.sheets = this.sheets.filter((s) => s !== this.active);
    this.sheets.splice(pos - 1, 0, this.active);
  }
  setSpreadsheetTimeZone(tz) { this.tz = tz; }
  getSpreadsheetTimeZone() { return this.tz; }
  toast(msg, title) { this.toasts.push({ msg, title }); }
  /** What Sheets does to typed-in text in a cell that isn't plain text. */
  autoConvert(text) {
    const t = text.trim();
    let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (m) return this.ctxDate(midnightIn(+m[1], +m[2], +m[3], this.tz));
    m = t.match(/^([A-Za-z]{3,9}) (\d{4})$/);
    if (m) {
      const i = MONTHS.findIndex((name) => name.toLowerCase().startsWith(m[1].toLowerCase()));
      if (i !== -1 && m[1].length >= 3) return this.ctxDate(midnightIn(+m[2], i + 1, 1, this.tz));
    }
    if (/^[+-]?\d+(\.\d+)?$/.test(t) && !/^0\d/.test(t)) return Number(t);
    return text;
  }
}

// ------------------------------------------------------------------ the runtime

export function createGas(options = {}) {
  const tz = options.tz || 'Asia/Singapore';
  const state = {
    now: options.now ? new Date(options.now).getTime() : Date.now(),
    activeUser: options.activeUser === undefined ? 'admin@example.org' : options.activeUser,
    effectiveUser: options.effectiveUser === undefined ? 'admin@example.org' : options.effectiveUser,
    props: new Map(),
    cache: new Map(),
    mail: [],
    triggers: [],
    alerts: [],
    dialogs: [],
    menus: [],
    alertAnswer: 'OK',
    webAppUrl: options.webAppUrl === undefined ? null : options.webAppUrl,
    logs: [],
  };
  const ss = new FakeSpreadsheet();
  const built = buildAll();

  const Button = { OK: 'OK', CANCEL: 'CANCEL', YES: 'YES', NO: 'NO', CLOSE: 'CLOSE' };
  const ButtonSet = { OK: 'OK', OK_CANCEL: 'OK_CANCEL', YES_NO: 'YES_NO', YES_NO_CANCEL: 'YES_NO_CANCEL' };

  function menu(title) {
    const m = {
      title, items: [],
      addItem(caption, fn) { this.items.push({ caption, fn }); return this; },
      addSeparator() { this.items.push({ separator: true }); return this; },
      addSubMenu(sub) { this.items.push({ sub }); return this; },
      addToUi() { state.menus.push(this); },
    };
    return m;
  }

  function htmlOutput(content) {
    return {
      content, title: '', meta: {}, width: 0, height: 0,
      setTitle(t) { this.title = t; return this; },
      getTitle() { return this.title; },
      addMetaTag(n, v) { this.meta[n] = v; return this; },
      setWidth(w) { this.width = w; return this; },
      setHeight(h) { this.height = h; return this; },
      setXFrameOptionsMode() { return this; },
      setSandboxMode() { return this; },
      getContent() { return this.content; },
      append(s) { this.content += s; return this; },
    };
  }

  function builder() {
    const rule = { list: null, allowInvalid: true };
    return {
      requireValueInList(list, show) { rule.list = list.slice(); rule.show = show; return this; },
      requireCheckbox() { rule.checkbox = true; return this; },
      setAllowInvalid(b) { rule.allowInvalid = b; return this; },
      setHelpText(t) { rule.help = t; return this; },
      build() { return rule; },
    };
  }

  const globals = {
    console: options.quiet ? { log() {}, warn() {}, error() {} } : console,
    Logger: { log: (...a) => state.logs.push(a.join(' ')) },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      getActive: () => ss,
      openById: (id) => {
        if (id !== ss.getId()) throw new Error('Unexpected error while getting the method or property openById on object SpreadsheetApp.');
        return ss;
      },
      getUi: () => ({
        createMenu: menu,
        alert(title, message, buttons) {
          state.alerts.push({ title, message, buttons });
          return state.alertAnswer;
        },
        showModalDialog(html, title) { state.dialogs.push({ html, title }); },
        showSidebar(html) { state.dialogs.push({ html, sidebar: true }); },
        Button,
        ButtonSet,
      }),
      newDataValidation: builder,
      ProtectionType: { SHEET: 'SHEET', RANGE: 'RANGE' },
      flush() {},
    },
    HtmlService: {
      // Files are found by their exact project name. htmlNameSuffix: '.html'
      // copies an admin who typed "Scanner.html" (saved as Scanner.html.html);
      // missingHtml leaves files out.
      createHtmlOutputFromFile: (name) => {
        const suffix = options.htmlNameSuffix || '';
        const base = suffix && name.endsWith(suffix) ? name.slice(0, -suffix.length) : (suffix ? null : name);
        const missing = (options.missingHtml || []).includes(base);
        const file = base === null || missing ? undefined : built['apps-script/' + base + '.html'];
        if (file === undefined) throw new Error('No HTML file named ' + name + ' was found.');
        return htmlOutput(file);
      },
      createHtmlOutput: (html) => htmlOutput(html || ''),
      XFrameOptionsMode: { ALLOWALL: 'ALLOWALL', DEFAULT: 'DEFAULT' },
      SandboxMode: { IFRAME: 'IFRAME' },
    },
    ContentService: {
      createTextOutput: (text) => ({
        text, mime: 'text/plain',
        setMimeType(m) { this.mime = m; return this; },
        getContent() { return this.text; },
        getMimeType() { return this.mime; },
      }),
      MimeType: { JSON: 'application/json', TEXT: 'text/plain' },
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (state.props.has(k) ? state.props.get(k) : null),
        setProperty(k, v) { state.props.set(k, String(v)); return this; },
        deleteProperty(k) { state.props.delete(k); return this; },
        getProperties: () => Object.fromEntries(state.props),
      }),
    },
    LockService: {
      getScriptLock: () => ({
        held: false,
        waitLock(ms) { if (!(ms > 0)) throw new Error('bad timeout'); this.held = true; },
        tryLock() { this.held = true; return true; },
        releaseLock() { this.held = false; },
        hasLock() { return this.held; },
      }),
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => {
          const hit = state.cache.get(k);
          return hit && hit.until > state.now ? hit.value : null;
        },
        put: (k, v, secs) => { state.cache.set(k, { value: String(v), until: state.now + (secs || 600) * 1000 }); },
        remove: (k) => { state.cache.delete(k); },
      }),
    },
    Session: {
      getActiveUser: () => ({ getEmail: () => state.activeUser }),
      getEffectiveUser: () => ({ getEmail: () => state.effectiveUser }),
      getScriptTimeZone: () => tz,
    },
    Utilities: {
      formatDate,
      getUuid: () => randomUUID(),
      sleep() {},
    },
    MailApp: {
      sendEmail(arg) {
        if (typeof arg !== 'object' || !arg.to || !arg.subject) throw new Error('Invalid email');
        state.mail.push(arg);
      },
      getRemainingDailyQuota: () => 100,
    },
    ScriptApp: {
      WeekDay: { MONDAY: 'MONDAY', TUESDAY: 'TUESDAY', WEDNESDAY: 'WEDNESDAY', THURSDAY: 'THURSDAY', FRIDAY: 'FRIDAY', SATURDAY: 'SATURDAY', SUNDAY: 'SUNDAY' },
      getProjectTriggers: () => state.triggers.slice(),
      deleteTrigger: (t) => { state.triggers = state.triggers.filter((x) => x !== t); },
      newTrigger: (fn) => {
        const t = { fn, uid: String(1000 + state.triggers.length + Math.floor(Math.random() * 1e6)), getHandlerFunction: () => fn };
        t.getUniqueId = () => t.uid;
        const time = {
          everyHours(n) { t.everyHours = n; return this; },
          onWeekDay(d) { t.weekDay = d; return this; },
          atHour(h) { t.atHour = h; return this; },
          nearMinute(m) { t.nearMinute = m; return this; },
          create() { state.triggers.push(t); return t; },
        };
        return { timeBased: () => time };
      },
      getService: () => ({ getUrl: () => state.webAppUrl }),
    },
  };

  const context = vm.createContext(globals);
  // A clock the tests control: new Date() and Date.now() inside the script.
  vm.runInContext(
    `(function () {
      const RealDate = Date;
      const clock = { now: ${state.now} };
      class FakeDate extends RealDate {
        constructor(...args) { if (args.length === 0) super(clock.now); else super(...args); }
        static now() { return clock.now; }
      }
      FakeDate.UTC = RealDate.UTC;
      FakeDate.parse = RealDate.parse;
      globalThis.Date = FakeDate;
      globalThis.__clock = clock;
    })();`,
    context,
  );
  ss.ctxDate = (d) => vm.runInContext(`new Date(${d.getTime()})`, context);

  vm.runInContext(built['apps-script/Code.gs'], context, { filename: 'Code.gs' });

  const gas = {
    context,
    ss,
    state,
    /** Call a function in the script, like Apps Script would. */
    run(name, ...args) {
      if (typeof context[name] !== 'function') throw new Error('No function ' + name);
      return context[name](...args);
    },
    /** Evaluate an expression inside the script, for private helpers. */
    eval(expr) { return vm.runInContext(expr, context); },
    setNow(when) {
      state.now = new Date(when).getTime();
      vm.runInContext(`__clock.now = ${state.now}`, context);
    },
    asVisitor() { state.activeUser = ''; state.effectiveUser = 'admin@example.org'; },
    asAdmin() { state.activeUser = 'admin@example.org'; state.effectiveUser = 'admin@example.org'; },
    sheet(name) { return ss.getSheetByName(name); },
    table(name) {
      const rows = ss.getSheetByName(name).dump();
      const [headers, ...body] = rows;
      return body.map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i]])));
    },
  };
  return gas;
}
