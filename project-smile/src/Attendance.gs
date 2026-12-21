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
