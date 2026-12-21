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
