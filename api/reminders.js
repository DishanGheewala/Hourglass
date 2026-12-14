// GET /api/reminders?key=CRON_SECRET: sends any reminder alerts that are due right now.
// Called every 5 minutes by a free timer (the Apps Script trigger in apps-script.gs, SETUP.md step 5),
// so alerts arrive even when the app is closed.
import { sendNotification } from 'web-push';
import { sendError } from './_lib.js';
import { listDocs, patchData, getData } from './_fs.js';
import { refreshAccess, newReplies } from './_gmail.js';
import { getVapid, vapidSubject } from './_push.js';

export const config = { maxDuration: 60 };
const WINDOW_MIN = 45; // send a missed alert up to 45 minutes late, never twice in one day

function localNow(tz) {
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  } catch {
    return localNow('UTC');
  }
  const p = Object.fromEntries(parts.map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}
const toMin = t => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };

export default async function handler(req, res) {
  try {
    const secret = process.env.CRON_SECRET;
    const given = req.query.key || (req.headers.authorization || '').replace(/^Bearer /, '');
    if (!secret || given !== secret) return res.status(401).json({ error: 'bad key' });
    const v = await getVapid();
    const vapidDetails = { subject: vapidSubject(), publicKey: v.publicKey, privateKey: v.privateKey };
    const users = await listDocs('users', ['alerts', 'subs', 'tz', 'sent', 'queue', 'gmailBg', 'watched', 'mailNotified', 'mailInbox']);
    let sent = 0, failed = 0, withDevices = 0, dueCount = 0;
    const errors = [], detail = [];
    for (const u of users) {
      const d = u.data;
      const subs = Array.isArray(d.subs) ? d.subs : [];
      if (!subs.length) continue;
      withDevices++;
      const now = localNow(d.tz || 'UTC');
      const done = { ...(d.sent || {}) };
      const akey = a => a.time + (a.label ? '|' + a.label : ''); // alerts at the same time are separate if their messages differ
      const due = (Array.isArray(d.alerts) ? d.alerts : []).filter(a => {
        const m = toMin(a.time);
        return Number.isFinite(m) && now.minutes >= m && now.minutes - m < WINDOW_MIN && done[akey(a)] !== now.date;
      });
      if (req.query.debug) detail.push({ user: u.id.slice(0, 6), tz: d.tz || 'UTC(default)', localNow: `${now.date} ${String(Math.floor(now.minutes / 60)).padStart(2, '0')}:${String(now.minutes % 60).padStart(2, '0')}`, devices: subs.length, alerts: (d.alerts || []).map(a => `${a.time}${done[akey(a)] === now.date ? ' (already sent today)' : ''}`), due: due.map(a => a.time) });
      // reminders for events and schedule blocks: the app saves exact times (ms) in a short list; send what is due and drop it
      const queue = Array.isArray(d.queue) ? d.queue : [];
      const nowMs = Date.now();
      const dueQ = queue.filter(q => q && q.at <= nowMs && nowMs - q.at < WINDOW_MIN * 60000);
      const keepQ = queue.filter(q => q && q.at > nowMs);
      if (!due.length && !dueQ.length && keepQ.length === queue.length) continue;
      dueCount += due.length + dueQ.length;
      const dead = new Set();
      for (const a of due) {
        const payload = JSON.stringify({ title: 'Hourglass', body: a.label || 'Time to log your day: sleep, study/work and free time.', url: '/app/', tag: 'hg-' + akey(a) });
        for (const s of subs) {
          try { await sendNotification(s, payload, { vapidDetails, TTL: 3600 }); sent++; }
          catch (e) { failed++; if (errors.length < 3) errors.push(`${e.statusCode || ''} ${String(e.body || e.message).slice(0, 120)}`.trim()); if (e.statusCode === 404 || e.statusCode === 410) dead.add(s.endpoint); else console.error('push failed', e.statusCode, e.body); }
        }
        done[akey(a)] = now.date;
      }
      for (const q of dueQ) {
        const payload = JSON.stringify({ title: 'Hourglass', body: String(q.text || 'Reminder').slice(0, 200), url: /^\/app\/(\?week=1)?$/.test(q.url || '') ? q.url : '/app/', tag: 'hg-q-' + q.key });
        for (const s of subs) {
          try { await sendNotification(s, payload, { vapidDetails, TTL: 3600 }); sent++; }
          catch (e) { failed++; if (errors.length < 3) errors.push(`${e.statusCode || ''} ${String(e.body || e.message).slice(0, 120)}`.trim()); if (e.statusCode === 404 || e.statusCode === 410) dead.add(s.endpoint); else console.error('push failed', e.statusCode, e.body); }
        }
      }
      const update = { sent: done };
      if (keepQ.length !== queue.length) update.queue = keepQ;
      if (dead.size) update.subs = subs.filter(s => !dead.has(s.endpoint));
      await patchData(`users/${u.id}`, update);
    }
    // replies to emails the student sent from Hourglass (every run, only for students who switched this on)
    let mail = 0;
    {
      for (const u of users) {
        const d = u.data, subs = Array.isArray(d.subs) ? d.subs : [];
        const since = Date.now() - 30 * 86400000;
        const watched = (Array.isArray(d.watched) ? d.watched : []).filter(w => w && w.sentAt >= since);
        if (!d.gmailBg || !subs.length || !watched.length) continue;
        try {
          const sec = (await getData(`secrets/${u.id}`)) || {};
          if (!sec.gmailRefresh) continue;
          let access;
          try { access = (await refreshAccess(sec.gmailRefresh)).access_token; }
          catch (e) { if (e.code === 'invalid_grant') { await patchData(`secrets/${u.id}`, { gmailRefresh: '' }); await patchData(`users/${u.id}`, { gmailBg: false }); } continue; } // access was cancelled or expired
          const found = await newReplies({ watched, notified: d.mailNotified || {}, me: sec.email || '', access });
          if (!found.length) continue;
          const dead = new Set();
          for (const f of found.slice(0, 5)) {
            const payload = JSON.stringify({ title: `${f.from} replied to your email`, body: `“${f.subject}”${f.snippet ? ': ' + f.snippet : ''}`.slice(0, 200), url: '/app/', tag: 'hg-mail-' + f.id });
            for (const s of subs) {
              try { await sendNotification(s, payload, { vapidDetails, TTL: 3600 }); sent++; mail++; }
              catch (e) { failed++; if (e.statusCode === 404 || e.statusCode === 410) dead.add(s.endpoint); else console.error('mail push failed', e.statusCode, e.body); }
            }
          }
          const mn = { ...(d.mailNotified || {}) };
          for (const f of found) mn[f.threadId] = [...new Set([...(mn[f.threadId] || []), f.id])].slice(-20);
          const keep = Object.fromEntries(Object.entries(mn).filter(([k]) => watched.some(w => w.threadId === k)));
          // also leave the reply itself for the app, so it shows up in the chat the next time the app opens
          const inbox = [...(Array.isArray(d.mailInbox) ? d.mailInbox : []), ...found.map(f => ({ id: f.id, threadId: f.threadId, from: f.from, subject: f.subject, body: f.body, at: Date.now() }))];
          const uniq = [...new Map(inbox.map(x => [x.id, x])).values()].slice(-10);
          await patchData(`users/${u.id}`, { mailNotified: keep, mailInbox: uniq, ...(dead.size ? { subs: subs.filter(s => !dead.has(s.endpoint)) } : {}) });
        } catch (e) { console.error('mail check', u.id.slice(0, 6), e.message); }
      }
    }
    res.status(200).json({ ok: true, sent, mail, users: users.length, withDevices, due: dueCount, failed, ...(errors.length ? { errors } : {}), ...(req.query.debug ? { detail } : {}) });
  } catch (err) { sendError(res, err); }
}
