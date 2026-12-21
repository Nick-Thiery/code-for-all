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
  return HtmlService.createHtmlOutputFromFile('Scanner')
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
