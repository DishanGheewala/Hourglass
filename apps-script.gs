/**
 * Hourglass research endpoint + reminder timer.
 * Paste this into Extensions -> Apps Script inside a Google Sheet in YOUR Drive (see SETUP.md, step 2),
 * then Deploy -> Manage deployments -> edit (pencil) -> Version: New version -> Deploy.
 *
 * 1. Receives logs from consenting students and writes them to the "Logs" tab, using a random
 *    study code (never a User ID, name or email). Rows are never deleted: if a student deletes a
 *    log in the app, the row is only marked "Deleted in app", so collected data is kept.
 * 2. Records each consenting participant on the "Participants" tab.
 *    Optional stress check-ins (only from students who ticked the extra box) go to the "Check-ins" tab,
 *    and anonymous feedback from the app's feedback button is saved on the "Feedback" tab AND emailed to the
 *    Google account that owns this script (the Note column says whether the email was sent).
 * 3. Optional: every minute, asks the Vercel app to send any reminder alerts that are due
 *    (run setupReminderTimer once; see SETUP.md, step 5).
 */
const STUDY_KEY = '9837rjc9urnc834rny987c49c08n30c98038ch7f'; // must match STUDY_KEY in app/config.js exactly

// For the reminder timer (SETUP.md, step 5). Leave as is if you don't use push alerts.
const APP_URL = 'https://YOUR-SITE.vercel.app'; // your Vercel address, no trailing slash
const CRON_SECRET = 'PASTE-THE-SAME-CRON_SECRET-YOU-SET-IN-VERCEL';

const SHEET_NAME = 'Logs';
const HEADERS = ['Participant code', 'Category', 'Date', 'Hours', 'Rating (sleepiness or productivity)', 'Last updated', 'Status'];
const PARTICIPANTS = 'Participants';
const P_HEADERS = ['Participant code', 'Consented at', 'Last seen'];
const CHECKINS = 'Check-ins';
const C_HEADERS = ['Participant code', 'Date', 'Q1 unable to control (0-4)', 'Q2 confident handling problems (0-4)', 'Q3 things going my way (0-4)', 'Q4 difficulties piling up (0-4)', 'PSS-4 score (0-16; Q2 and Q3 reversed)', 'Mood (1-5)', 'Last updated'];
const FEEDBACK = 'Feedback';
const F_HEADERS = ['Received', 'Type', 'Message', 'Screen', 'Note', 'Subject'];
const LABELS = { sleep: 'Sleep', work: 'Study/Work', free: 'Free time' };

function doGet() {
  return out_({ ok: true, message: 'Hourglass research endpoint is running.' });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    const d = JSON.parse(e.postData.contents);
    if (d.key !== STUDY_KEY) return out_({ ok: false, error: 'bad key' });

    // Anonymous feedback from the app's feedback button (no participant code needed).
    if (d.action === 'feedback') {
      const msg = String(d.message || '').trim().slice(0, 1000);
      if (msg.length < 3) return out_({ ok: false, error: 'empty' });
      const type = String(d.type || 'Other').replace(/[^A-Za-z ]/g, '').slice(0, 20) || 'Other';
      const screen = String(d.screen || '').replace(/[^a-z]/g, '').slice(0, 30);
      const subject = String(d.subject || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 80);
      let note = 'emailed';
      try {
        MailApp.sendEmail({
          to: Session.getEffectiveUser().getEmail(), // you: the account that owns this script
          subject: 'Hourglass feedback: ' + (subject || type),
          body: (subject ? 'Subject: ' + subject + '\n\n' : '') + msg + '\n\n(Anonymous. Type: ' + type + '. Sent from the "' + (screen || '?') + '" screen at ' + new Date().toISOString() + ')'
        });
      } catch (mailErr) { // email not allowed yet or over the daily limit: the sheet still has it
        note = 'email failed: ' + String(mailErr).slice(0, 200);
      }
      getSheet_(FEEDBACK, F_HEADERS).appendRow([new Date().toISOString(), safe_(type), safe_(msg), safe_(screen), note, safe_(subject)]);
      return out_({ ok: true });
    }
    if (!/^P-[A-Z0-9]{8}$/.test(String(d.code || ''))) return out_({ ok: false, error: 'bad code' });

    if (d.action === 'consent') {
      touchParticipant_(d.code, true);
      return out_({ ok: true });
    }

    // A weekly stress check-in (PSS-4 answers 0-4 and a mood 1-5), one row per participant per date.
    if (d.action === 'checkin') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d.date || ''))) return out_({ ok: false, error: 'bad entry' });
      const a = Array.isArray(d.a) ? d.a.map(Number) : [];
      const mood = Number(d.mood);
      if (a.length !== 4 || a.some(v => !(v >= 0 && v <= 4 && v === Math.floor(v))) || !(mood >= 1 && mood <= 5)) return out_({ ok: false, error: 'bad checkin' });
      const score = a[0] + (4 - a[1]) + (4 - a[2]) + a[3];
      const cs = getSheet_(CHECKINS, C_HEADERS);
      const crow = [d.code, d.date, a[0], a[1], a[2], a[3], score, mood, new Date().toISOString()];
      const cv = cs.getDataRange().getValues();
      let ci = -1;
      for (let i = 1; i < cv.length; i++) if (cv[i][0] === d.code && String(cv[i][1]) === d.date) { ci = i + 1; break; }
      if (ci > 0) cs.getRange(ci, 1, 1, crow.length).setValues([crow]); else cs.appendRow(crow);
      touchParticipant_(d.code, false);
      return out_({ ok: true, updated: ci > 0 });
    }

    if (!LABELS[d.category] || !/^\d{4}-\d{2}-\d{2}$/.test(String(d.date || ''))) return out_({ ok: false, error: 'bad entry' });
    const sh = getSheet_(SHEET_NAME, HEADERS);
    const label = LABELS[d.category];
    const match = r => r[0] === d.code && r[1] === label && String(r[2]) === d.date;
    const values = sh.getDataRange().getValues();
    let rowIndex = -1;
    for (let i = 1; i < values.length; i++) if (match(values[i])) { rowIndex = i + 1; break; }

    if (d.action === 'delete') {
      // Keep the data; just mark it.
      if (rowIndex > 0) sh.getRange(rowIndex, 7).setValue('Deleted in app ' + new Date().toISOString());
      return out_({ ok: true });
    }

    if (d.action === 'upsert') {
      const hours = Number(d.hours);
      const rating = d.rating === null || d.rating === undefined || d.rating === '' ? '' : Number(d.rating);
      if (!(hours >= 0 && hours <= 24)) return out_({ ok: false, error: 'bad hours' });
      if (rating !== '' && !(rating >= 1 && rating <= 10)) return out_({ ok: false, error: 'bad rating' });
      const row = [d.code, label, d.date, hours, rating, new Date().toISOString(), 'Active'];
      if (rowIndex > 0) sh.getRange(rowIndex, 1, 1, row.length).setValues([row]);
      else sh.appendRow(row);
      touchParticipant_(d.code, false);
      return out_({ ok: true, updated: rowIndex > 0 });
    }

    return out_({ ok: false, error: 'unknown action' });
  } catch (err) {
    return out_({ ok: false, error: String(err) });
  } finally {
    try { lock.releaseLock(); } catch (x) {}
  }
}

function touchParticipant_(code, consented) {
  const sh = getSheet_(PARTICIPANTS, P_HEADERS);
  const values = sh.getDataRange().getValues();
  const now = new Date().toISOString();
  for (let i = 1; i < values.length; i++) {
    if (values[i][0] === code) { sh.getRange(i + 1, 3).setValue(now); return; }
  }
  sh.appendRow([code, consented ? now : '', now]);
}

function getSheet_(name, headers) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.appendRow(headers);
    sh.getRange(1, 1, 1, headers.length).setFontWeight('bold');
    sh.setFrozenRows(1);
  } else if (sh.getLastColumn() < headers.length) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold'); // adds new columns to an older sheet
  }
  if (name === SHEET_NAME) sh.getRange('C:C').setNumberFormat('@'); // keep dates as plain text (YYYY-MM-DD)
  if (name === CHECKINS) sh.getRange('B:B').setNumberFormat('@');
  return sh;
}

// Stops text typed by a user from being run as a spreadsheet formula.
function safe_(t) {
  return /^[=+\-@]/.test(t) ? "'" + t : t;
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// ---------- Reminder timer (SETUP.md, step 5) ----------
// Run this function once from the Apps Script editor (select it, press Run, approve).
function setupReminderTimer() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'sendDueReminders').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('sendDueReminders').timeBased().everyMinutes(1) // Apps Script's fastest timer. Use 5 if many students use the app (free Firebase read limits).create();
  sendDueReminders();
}

function sendDueReminders() {
  const base = APP_URL.replace(/\/app\/?$/, '').replace(/\/$/, ''); // works with or without a trailing /app/
  const r = UrlFetchApp.fetch(base + '/api/reminders?key=' + encodeURIComponent(CRON_SECRET), { muteHttpExceptions: true });
  console.log(r.getResponseCode() + ' ' + r.getContentText());
}

// Run this once from the editor (select it, press Run, approve) so Google lets the script send you email, then send yourself a test.
function testEmail() {
  MailApp.sendEmail(Session.getEffectiveUser().getEmail(), 'Hourglass feedback email test', 'If you can read this, feedback from the app will be emailed to you.');
  console.log('Sent to ' + Session.getEffectiveUser().getEmail());
}

// Run this from the editor to check that the sheet works (it adds a TEST row you can delete).
function testWrite() {
  const res = doPost({ postData: { contents: JSON.stringify({ key: STUDY_KEY, code: 'P-TEST0000', action: 'upsert', category: 'sleep', date: '2000-01-01', hours: 8, rating: 5 }) } });
  console.log(res.getContent());
}
