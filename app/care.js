// Wellbeing features: weekly stress check-in (PSS-4 + mood), weekly summary, Get help page,
// streaks, gentle daily nudge, feedback button and the first-time tour.
// Everything is stored on the student's own profile document, so no extra database setup is needed.
import { esc, todayISO, addDays, fmtHM, fmtDate, daysBetween, shortDate } from './util.js';

let C = null; // set by initCare: { state, $, $$, ic, toast, openModal, closeModal, patchProfile, post, researchReady }
export const initCare = ctx => { C = ctx; };

const CATS3 = ['sleep', 'work', 'free'];
const ONE_DAY = 86400000;

// ---------- the check-in questions ----------
// Perceived Stress Scale, 4-item version (PSS-4; Cohen & Williamson, 1988). Items 2 and 3 are scored backwards.
// The original asks about "the last month"; Hourglass asks about "the last week" so it can be repeated weekly.
const PSS = [
  { q: 'felt that you were unable to control the important things in your life', rev: false },
  { q: 'felt confident about your ability to handle your personal problems', rev: true },
  { q: 'felt that things were going your way', rev: true },
  { q: 'felt that difficulties were piling up so high that you could not overcome them', rev: false }
];
const FREQ = ['Never', 'Almost never', 'Sometimes', 'Fairly often', 'Very often'];
const MOODS = [['1', '😞', 'Rough'], ['2', '😕', 'Low'], ['3', '😐', 'Okay'], ['4', '🙂', 'Good'], ['5', '😄', 'Great']];
export const pssScore = a => a.reduce((s, v, i) => s + (PSS[i].rev ? 4 - v : v), 0);
export const band = s => (s <= 5 ? { k: 'low', label: 'Lower stress', color: 'var(--free)' } : s <= 10 ? { k: 'mid', label: 'Moderate stress', color: 'var(--work)' } : { k: 'high', label: 'Higher stress', color: 'var(--danger)' });
const BAND_TEXT = {
  low: 'Looks like a lower-stress week. Keep doing what is working for you.',
  mid: 'A moderate amount of stress, which is very common for students. Sleep, short breaks and talking to someone can help.',
  high: "That's a higher-stress week. You're not alone, and it's okay to ask for help. Talking to a trusted adult can really help. The Get help page has people you can reach right now."
};

const checkins = () => (Array.isArray(C.state.profile?.checkins) ? [...C.state.profile.checkins].filter(c => c && c.date && Array.isArray(c.a)).sort((a, b) => a.date.localeCompare(b.date)) : []);
export const sharing = p => !!(p && p.consent && p.consentV >= 2);
const isRough = c => c && (c.score >= 11 || c.mood === 1);

// ---------- streaks ----------
export function streaks(logs, today = todayISO()) {
  const days = [...new Set(logs.map(l => l.date))].filter(d => d <= today).sort();
  const set = new Set(days);
  let cur = 0, d = set.has(today) ? today : addDays(today, -1);
  while (set.has(d)) { cur++; d = addDays(d, -1); }
  let best = 0, run = 0, prev = null;
  for (const x of days) { run = prev && addDays(prev, 1) === x ? run + 1 : 1; if (run > best) best = run; prev = x; }
  return { cur, best, loggedToday: set.has(today) };
}
const MILESTONES = { 3: 'Three days in a row!', 7: 'A whole week. Great habit!', 14: 'Two weeks straight. Impressive!', 30: 'A 30-day streak. Wow!', 60: '60 days. Incredible!', 100: '100 days!' };

// ---------- the top of the Log tab: streak and gentle nudges ----------
const dismissKey = k => `hg_dis_${k}_${todayISO()}`;
const dismissed = k => { try { return localStorage.getItem(dismissKey(k)) === '1'; } catch { return false; } };
const daysSince = iso => daysBetween(iso, todayISO());
// A "week" runs Monday to Sunday. The weekly summary covers the week that just ended and opens on Monday.
// The check-in is done once per week, so it can't be repeated every day.
const MON = iso => { let d = iso; while (new Date(d + 'T12:00:00').getDay() !== 1) d = addDays(d, -1); return d; };
const weekEnd = iso => addDays(MON(iso), -1); // the Sunday that ended the last full Mon-Sun week before `iso`
// The check-in can only be done on the Monday the weekly summary comes out. After that day it is view-only (it can still be deleted).
const isMonday = () => new Date(todayISO() + 'T12:00:00').getDay() === 1;
const doneThisWeek = () => { const l = checkins().pop(); return !!l && l.date >= MON(todayISO()); };
export function checkinDue() { const l = checkins().pop(); return isMonday() && (!l || l.date < todayISO()); }

export function logTopHTML(logs) {
  const { cur, best, loggedToday } = streaks(logs);
  const parts = [];
  if (cur > 0) {
    parts.push(`<div class="streak"><span class="flame" aria-hidden="true">🔥</span><div><b>${cur}-day streak</b><small>${MILESTONES[cur] || (loggedToday ? 'Logged today. See you tomorrow!' : 'Log today to keep it going.')}${best > cur ? ` Best: ${best}.` : ''}</small></div></div>`);
  } else if (best > 0) {
    parts.push(`<div class="streak off"><span class="flame" aria-hidden="true">🔥</span><div><b>Start a new streak</b><small>Your best was ${best} ${best === 1 ? 'day' : 'days'}. Log today to begin again.</small></div></div>`);
  }
  const last = checkins().pop();
  if (last && daysSince(last.date) <= 7 && isRough(last) && !dismissed('rough')) {
    parts.push(`<div class="nudge help"><div><b>Rough week?</b><small>You're not alone. There are people you can talk to right now.</small></div><button class="btn small" data-action="goto" data-t="help">Get help</button><button class="icon-btn x" data-action="nudge-hide" data-k="rough" aria-label="Hide">×</button></div>`);
  }
  // the weekly summary (with the stress check-in): highlighted when it's due, a quiet link the rest of the time
  if (checkinDue() && !dismissed('week')) {
    parts.push(`<div class="nudge"><div><b>Your weekly summary is ready</b><small>See how your week went and do a 30-second stress check-in.</small></div><button class="btn small" data-action="goto" data-t="week">Open</button><button class="icon-btn x" data-action="nudge-hide" data-k="week" aria-label="Hide">×</button></div>`);
  } else {
    parts.push(`<div class="nudge quiet"><div><b>Weekly summary</b><small>${checkinDue() ? 'Ready to open.' : doneThisWeek() ? 'Your check-in is done for this week.' : 'See last week. The check-in opens on Monday.'}</small></div><button class="btn small" data-action="goto" data-t="week">Open</button></div>`);
  }
  if (!loggedToday && new Date().getHours() >= 17 && !dismissed('log')) {
    parts.push(`<div class="nudge"><div><b>You haven't logged today</b><small>${cur > 0 ? `A quick log keeps your ${cur}-day streak alive.` : 'It only takes a minute.'}</small></div><button class="icon-btn x" data-action="nudge-hide" data-k="log" aria-label="Hide">×</button></div>`);
  }
  return parts.join('');
}

// ---------- gentle daily nudge as a push notification ----------
// Added to the list of upcoming push reminders. The app rebuilds the list whenever you log, so once you have logged today, today's nudge is dropped.
const NUDGES = [
  'How was today? A quick log keeps your hours honest.',
  'Two minutes to log your day. Future you will like the graph.',
  'Log your sleep, study and free time while you remember it.',
  'Even a rough guess counts. Log your day.',
  'Take a moment for yourself and log how your day went.',
  'Quick one: log today so your trends stay accurate.',
  'Almost the end of the day. Log it, then relax.'
];
const ymd = iso => iso.replace(/-/g, '');
export function nudgeQueue(logs, profile, now = Date.now()) {
  const n = profile?.nudge;
  if (!n || !n.on || !/^\d{2}:\d{2}$/.test(n.time || '')) return [];
  const [h, mi] = n.time.split(':').map(Number);
  const t0 = todayISO(), { cur, loggedToday } = streaks(logs, t0);
  const out = [];
  for (let i = 0; i < 21; i++) {
    const iso = addDays(t0, i);
    if (i === 0 && loggedToday) continue;
    const [y, mo, da] = iso.split('-').map(Number);
    const at = new Date(y, mo - 1, da, h, mi).getTime();
    if (at <= now) continue;
    const text = i === 0 && cur >= 2 ? `Log today to keep your ${cur}-day streak 🔥` : NUDGES[(da + mo) % NUDGES.length];
    out.push({ at, key: 'n:' + ymd(iso), text });
  }
  return out;
}

// ---------- Monday notification for the weekly summary ----------
// On by default (needs alerts turned on for the device). Skipped for today once the check-in is done.
export const weeklyCfg = p => ({ on: p?.weekly?.on !== false, time: /^\d{2}:\d{2}$/.test(p?.weekly?.time || '') ? p.weekly.time : '17:00' });
export function weeklyQueue(profile, now = Date.now()) {
  const cfg = weeklyCfg(profile);
  if (!cfg.on) return [];
  const [h, mi] = cfg.time.split(':').map(Number), t0 = todayISO(), out = [];
  for (let i = 0; i < 21; i++) {
    const iso = addDays(t0, i);
    if (new Date(iso + 'T12:00:00').getDay() !== 1) continue; // Mondays only
    if (i === 0 && !checkinDue()) continue; // already did this week's
    const [y, mo, da] = iso.split('-').map(Number), at = new Date(y, mo - 1, da, h, mi).getTime();
    if (at > now) out.push({ at, key: 'w:' + ymd(iso), text: 'Your weekly summary is ready. See how your week went and check in.', url: '/app/?week=1' });
  }
  return out;
}

// ---------- weekly summary ----------
function weekStats(logs, endISO) {
  const start = addDays(endISO, -6);
  const inRange = logs.filter(l => l.date >= start && l.date <= endISO);
  const out = { days: new Set(inRange.map(l => l.date)).size };
  for (const c of CATS3) {
    const r = inRange.filter(l => l.category === c);
    out[c] = { n: r.length, avg: r.length ? r.reduce((s, l) => s + l.hours, 0) / r.length : null };
  }
  return out;
}
const delta = (a, b) => (a == null || b == null ? '' : Math.abs(a - b) < 0.25 ? 'same as last week' : `${a > b ? '↑' : '↓'} ${fmtHM(Math.abs(a - b))} vs last week`);
// A pattern in the student's own data (not proof of cause).
function pattern(logs, list) {
  const rows = list.map(c => { const s = weekStats(logs, weekEnd(c.date)).sleep; return s.n >= 3 ? { score: c.score, sleep: s.avg } : null; }).filter(Boolean);
  if (rows.length < 4) return '';
  const mid = rows.reduce((s, r) => s + r.score, 0) / rows.length; // split at the average score
  const hi = rows.filter(r => r.score > mid), lo = rows.filter(r => r.score <= mid);
  if (hi.length < 2 || lo.length < 2) return '';
  const avg = a => a.reduce((s, r) => s + r.sleep, 0) / a.length, d = avg(lo) - avg(hi);
  if (Math.abs(d) < 0.5) return '';
  return d > 0
    ? `In your own data, weeks with higher stress came with less sleep (${fmtHM(avg(hi))} a night vs ${fmtHM(avg(lo))} on calmer weeks). That's a pattern, not proof of cause.`
    : `In your own data, your higher-stress weeks actually had more sleep (${fmtHM(avg(hi))} vs ${fmtHM(avg(lo))}), so sleep may not be the main thing. That's a pattern, not proof of cause.`;
}
export function summaryHTML(logs) {
  const today = todayISO(), end = weekEnd(today);
  const w = weekStats(logs, end), p = weekStats(logs, addDays(end, -7));
  const list = checkins();
  const label = { sleep: 'Sleep', work: 'Study / Work', free: 'Free time' };
  const tiles = CATS3.map(c => `<div class="stat" data-cat="${c}"><b>${w[c].avg == null ? '–' : esc(fmtHM(w[c].avg))}</b><span>${esc(label[c])} per day<br><i>${esc(delta(w[c].avg, p[c].avg) || (w[c].n ? '' : 'no logs'))}</i></span></div>`).join('');
  const tips = [];
  if (w.sleep.n >= 3) tips.push(w.sleep.avg < 8 ? `You averaged ${fmtHM(w.sleep.avg)} of sleep a night. Teens need about 8–10 hours, so there's room to sleep a bit more.` : `You averaged ${fmtHM(w.sleep.avg)} of sleep a night, in the healthy 8–10 hour range for teens. Nice.`);
  const l2 = list.slice(-2);
  if (l2.length === 2) tips.push(l2[1].score === l2[0].score ? `Your stress score stayed at ${l2[1].score}/16 since your last check-in.` : `Your stress score went ${l2[1].score > l2[0].score ? 'up' : 'down'} from ${l2[0].score} to ${l2[1].score} (out of 16) since your last check-in.`);
  const pat = pattern(logs, list);
  if (pat) tips.push(pat);
  const range = `${fmtDate(addDays(end, -6))} – ${fmtDate(end)}`;
  const sofar = new Set(logs.filter(l => l.date >= MON(today) && l.date <= today).map(l => l.date)).size;
  return `<div class="card"><h3>${C.ic('chart')} Last week, Monday to Sunday</h3><p class="muted"><b>${esc(range)}</b> · logged ${w.days} of 7 days</p>
    ${w.days ? `<div class="stats" style="grid-template-columns:repeat(3,1fr)">${tiles}</div>` : '<div class="empty"><p>No logs from last week. Log a few days each week to see your weekly summary.</p></div>'}
    ${tips.map(t => `<div class="insight" data-cat="rating">${C.ic('info')}<span>${esc(t)}</span></div>`).join('')}
    <p class="muted" style="margin:10px 0 0">This week so far (from ${esc(fmtDate(MON(today)))}): logged ${sofar} ${sofar === 1 ? 'day' : 'days'}.</p></div>`;
}

// ---------- the Weekly summary page (summary + stress check-in) ----------
function barsSVG(list) {
  const pts = list.slice(-10);
  if (!pts.length) return '';
  const W = 320, H = 170, T = 22, B = 30, n = pts.length, slot = W / Math.max(n, 5), bw = Math.min(30, slot * 0.6);
  const y = v => T + (H - T - B) * (1 - v / 16);
  const bars = pts.map((c, i) => {
    const x = slot * i + (slot - bw) / 2, b = band(c.score);
    return `<rect x="${x.toFixed(1)}" y="${y(c.score).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(2, y(0) - y(c.score)).toFixed(1)}" rx="5" fill="${b.color}"/><text x="${(x + bw / 2).toFixed(1)}" y="${(y(c.score) - 5).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="700" fill="currentColor">${c.score}</text><text x="${(x + bw / 2).toFixed(1)}" y="${H - 10}" text-anchor="middle" font-size="9.5" fill="var(--muted)">${esc(shortDate(c.date))}</text>`;
  }).join('');
  const aria = `Stress scores out of 16: ${pts.map(c => `${fmtDate(c.date)}, ${c.score}`).join('; ')}`;
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(aria)}" style="width:100%;height:auto"><line x1="0" x2="${W}" y1="${y(0)}" y2="${y(0)}" stroke="var(--line)"/>${bars}</svg>`;
}
function resultCard(c) {
  if (!c) return '';
  const b = band(c.score), m = MOODS.find(x => +x[0] === c.mood);
  const ago = daysSince(c.date);
  return `<div class="card result" style="--bc:${b.color}"><p class="eyebrow">${ago === 0 ? 'Today' : ago === 1 ? 'Yesterday' : esc(fmtDate(c.date))} · ${m ? m[1] + ' ' + esc(m[2]) : ''}</p>
    <h3 class="bandline"><span class="dot"></span>${esc(b.label)} <small>(${c.score}/16)</small></h3>
    <p>${esc(BAND_TEXT[b.k])}</p>
    ${isRough(c) ? '<button class="btn" style="margin-top:10px" data-action="goto" data-t="help">Open the Get help page</button>' : ''}</div>`;
}
let redoing = false, ckHidden = false; // ckHidden: the student tucked the questions away for now
export function renderWeek() {
  const { $, state } = C, p = state.profile, list = checkins(), last = list[list.length - 1];
  const done = doneThisWeek(), canRedo = done && last.date === todayISO();
  if (!canRedo) redoing = false;
  const showForm = (checkinDue() && !ckHidden) || redoing;
  $('#tab-week').innerHTML = `
    <p style="margin:6px 0"><button class="btn small" data-action="goto" data-t="log">${C.ic('left', 'sm')} Back</button></p>
    <div class="pagehead" data-cat="rating"><span class="ico">${C.ic('chart')}</span><div><h2>Weekly summary</h2><p>Last week, Monday to Sunday, plus a 30-second stress check-in on Mondays. New every Monday.</p></div></div>
    <div id="ck-summary">${summaryHTML(state.logs)}</div>
    ${done ? resultCard(last) : ''}
    ${done && !showForm ? `<div class="card"><p style="margin:0">${C.ic('check', 'sm')} <b>Check-in done for this week.</b> The next one opens on Monday.${canRedo ? ' <button type="button" class="btn small" data-action="ck-redo" style="margin-left:6px">Fix my answers</button>' : ' It was saved on ' + esc(fmtDate(last.date)) + ' and can no longer be changed, but you can delete it below.'}</p></div>` : ''}
    ${checkinDue() && ckHidden && !showForm ? `<div class="card"><p style="margin:0">${C.ic('check', 'sm')} <b>Stress check-in hidden.</b> <button type="button" class="btn small" data-action="ck-show" style="margin-left:6px">Show it</button></p></div>` : ''}
    ${!done && !showForm && !checkinDue() ? `<div class="card"><p style="margin:0">${C.ic('clock', 'sm')} <b>The weekly check-in opens on Monday.</b> It can only be done on the day your summary comes out.</p></div>` : ''}
    ${showForm ? `<form data-form="checkin" class="card" id="ck-form"><div style="display:flex;align-items:center;justify-content:space-between;gap:10px"><h3>${redoing ? "Fix today's check-in" : 'Stress check-in'}</h3>${redoing ? `<button type="button" class="btn small" data-action="ck-redo-cancel">${C.ic('left', 'sm')} Back</button>` : `<button type="button" class="btn small" data-action="ck-hide">Hide</button>`}</div>
      <p class="muted">In the last week, how often have you…</p>
      ${PSS.map((q, i) => `<div class="qrow"><p class="qtext">${i + 1}. …${esc(q.q)}?</p><input type="hidden" name="q${i}" value="">
        <div class="ans5" role="group" aria-label="${esc(q.q)}">${FREQ.map((t, v) => `<button type="button" class="ans" data-action="ck-pick" data-q="${i}" data-v="${v}">${esc(t)}</button>`).join('')}</div></div>`).join('')}
      <div class="qrow"><p class="qtext">5. How's your mood overall this week?</p><input type="hidden" name="mood" value="">
        <div class="moods" role="group" aria-label="Mood">${MOODS.map(([v, e, t]) => `<button type="button" class="ans mood" data-action="ck-pick" data-q="m" data-v="${v}"><span>${e}</span>${esc(t)}</button>`).join('')}</div></div>
      <button class="primary">${C.ic('check')} Save check-in</button>
      <p class="muted" style="margin-top:10px">This is a quick self-check, not a medical test or a diagnosis. Based on the 4-question Perceived Stress Scale.</p></form>` : ''}
    ${list.length ? `<div class="card chartwrap"><h3>Your stress over time</h3><p class="muted">Lower is calmer. Scores run from 0 to 16.</p>${barsSVG(list)}</div>` : ''}
    ${list.length ? `<div class="card"><h3>Your check-ins</h3><p class="muted">Deleting one removes it from this app only. Anything already sent to the research study stays there.</p>
      ${[...list].reverse().map(c => `<div class="ckrow" style="display:flex;align-items:center;gap:10px;padding:8px 0;border-top:1px solid var(--line,#e5e5e5)"><div style="flex:1;min-width:0"><b>${esc(fmtDate(c.date))}</b><br><small class="muted">${c.score}/16 · ${esc(band(c.score).label)}</small></div><button type="button" class="btn small" data-action="ck-del" data-d="${esc(c.date)}" aria-label="Delete check-in from ${esc(fmtDate(c.date))}">Delete</button></div>`).join('')}</div>` : ''}
    ${sharing(p)
      ? `<div class="card"><p style="margin:0">${C.ic('lock', 'sm')} <b>Shared for research.</b> Your check-ins go to the study with your logs, under your random study code (never your name). To stop, open Settings → Research sharing → <b>Stop sharing</b>.</p></div>`
      : '<div class="card"><p class="muted" style="margin:0">Your check-ins stay private. If you would like to add your logs and check-ins to the research study, you can turn on research sharing in Settings.</p></div>'}`;
}
export function refreshSummary() { const el = C.$('#ck-summary'); if (el) el.innerHTML = summaryHTML(C.state.logs); }

// Check-ins are shared together with logs: automatically for students who agreed to research under the current consent (version 2).
// They stop only when the student stops sharing in Settings.
// Anything the sheet did not accept is simply tried again next time (so nothing is lost if the sheet script is old).
let syncing = false;
export async function syncCheckins() {
  const { state } = C, p = state.profile;
  if (syncing || !state.user || !sharing(p) || !C.researchReady()) return;
  syncing = true;
  const key = 'hg_ck_' + state.user.uid;
  try {
    let sent = {}; try { sent = JSON.parse(localStorage.getItem(key) || '{}'); } catch {}
    for (const c of checkins()) {
      const sig = `${c.score}|${c.a.join('')}|${c.mood}`;
      if (sent[c.date] === sig) continue;
      const j = await C.post({ action: 'checkin', code: p.participantCode, ts: new Date().toISOString(), date: c.date, a: c.a, score: c.score, mood: c.mood });
      if (!j || !j.ok) break;
      sent[c.date] = sig;
      try { localStorage.setItem(key, JSON.stringify(sent)); } catch {}
    }
  } finally { syncing = false; }
}

// ---------- the Get help tab ----------
// Nothing here calls or texts by itself: each button first asks "are you sure?", and only the second tap opens the phone or messages app.
const HELP = [
  { title: 'Call 988', small: 'Suicide &amp; Crisis Lifeline. You can also text 988 or chat at 988lifeline.org', href: 'tel:988', ask: 'Call 988?', note: 'This will start a phone call to the 988 Suicide &amp; Crisis Lifeline. A trained counselor answers, free and private.', go: 'Yes, call 988' },
  { title: 'Text 988', small: 'Same lifeline, by text message', href: 'sms:988', ask: 'Text 988?', note: 'This will open your messages app with a new message to 988. Type what you want to say and press send.', go: 'Yes, open messages' },
  { title: 'Text HOME to 741741', small: 'Crisis Text Line. Chat with a trained counselor', href: 'sms:741741', ask: 'Text the Crisis Text Line?', note: 'This will open your messages app with a new message to 741741. Type HOME and press send to start chatting with a counselor.', go: 'Yes, open messages' },
  { title: 'Text START to 678678', small: 'The Trevor Project, for LGBTQ+ young people. Or call 1-866-488-7386', href: 'sms:678678', ask: 'Text The Trevor Project?', note: 'This will open your messages app with a new message to 678678. Type START and press send to start chatting with a counselor.', go: 'Yes, open messages' },
  { title: 'Call 911', small: 'If you or someone else is in immediate danger', href: 'tel:911', ask: 'Call 911?', note: 'This will start a call to emergency services. Only call if you or someone else is in immediate danger.', go: 'Yes, call 911', danger: true }
];
export function renderHelp() {
  const ic = C.ic;
  C.$('#tab-help').innerHTML = `
    <div class="pagehead" data-cat="rating"><span class="ico">${ic('life')}</span><div><h2>Get help</h2><p>If things feel like too much, you don't have to handle it alone.</p></div></div>
    <div class="card helpnow"><h3>Talk to someone now (US)</h3>
      <p class="muted">Free, private and open 24/7. You do not need to be in a "big" crisis to reach out.</p>
      <div class="stack">
        ${HELP.map((h, i) => `<button type="button" class="btn helpbtn ${h.danger ? 'danger' : ''}" data-action="help-ask" data-i="${i}"><b>${esc(h.title)}</b><small>${h.small}</small></button>`).join('')}
      </div>
      <p class="muted" style="margin-top:10px">Tapping one asks you to confirm first, so nothing is called or texted by accident.</p>
      <p class="muted" style="margin-top:10px">Outside the US? Find a helpline in your country at findahelpline.com.</p></div>
    <div class="card"><h3>Talk to a trusted adult</h3>
      <p>A parent, school counselor, teacher, coach or doctor can help, and many people feel better after saying it out loud. If you're not sure how to start, you could say:</p>
      <p class="quote">"I've been feeling really stressed lately and I'd like some help figuring out what to do."</p></div>
    <div class="card"><h3>A quick way to calm down</h3>
      <p><b>Box breathing (1 minute):</b> breathe in for 4 seconds, hold for 4, breathe out for 4, hold for 4. Repeat 4 times.</p>
      <p><b>5-4-3-2-1:</b> name 5 things you can see, 4 you can feel, 3 you can hear, 2 you can smell and 1 you can taste.</p></div>
    <div class="card"><h3>When school feels like too much</h3>
      <ul class="tips"><li>Break big tasks into small steps and do the first one.</li><li>Sleep helps memory and mood. Aim for 8–10 hours.</li><li>Put the hardest task first, then take a short break.</li><li>Tell a teacher early if you're falling behind. Most will help.</li><li>Ask the Hourglass AI to plan your week.</li></ul></div>
    <div class="card"><p class="muted" style="margin:0">Hourglass is a time and stress tracker made by a student. It does not diagnose, treat or replace help from a doctor, counselor or other professional.</p></div>
    <div class="stack"><button class="btn" data-action="feedback">${ic('chat')} Send feedback</button><button class="btn" data-action="tour-open">Take the tour again</button></div>`;
}

// ---------- Settings pieces ----------
export function settingsHTML() {
  const p = C.state.profile, n = p.nudge || {}, ic = C.ic;
  return {
    nudge: `<div class="card"><h3>${ic('bell')} Gentle daily nudge</h3>
      <p class="muted">A friendly notification in the evening if you haven't logged yet. If you already logged, it stays quiet. It needs "Turn on alerts for this device" above.</p>
      <form data-form="nudge"><div class="row" style="margin-top:8px"><input type="time" name="t" value="${esc(n.time || '19:30')}" aria-label="Nudge time" required><button class="primary">${n.on ? 'Save time' : 'Turn on'}</button></div></form>
      ${n.on ? '<div class="stack"><button class="btn" data-action="nudge-off">Turn the nudge off</button></div>' : ''}</div>`,
    weekly: `<div class="card"><h3>${ic('bell')} Monday weekly summary</h3>
      <p class="muted">Every Monday you get a notification with last week's summary (Monday to Sunday) and your stress check-in. It needs "Turn on alerts for this device" above.</p>
      <form data-form="weekly"><div class="row" style="margin-top:8px"><input type="time" name="t" value="${esc(weeklyCfg(p).time)}"  aria-label="Monday notification time" required><button class="primary">${weeklyCfg(p).on ? 'Save time' : 'Turn on'}</button></div></form>
      ${weeklyCfg(p).on ? '<div class="stack"><button class="btn" data-action="weekly-off">Turn the Monday alert off</button></div>' : ''}</div>`,
    help: `<p class="setgrp">Help</p>
      <div class="card"><h3>${ic('chat')} Feedback and help</h3><p class="muted">Something broken or an idea to make Hourglass better? Tell me. It's anonymous.</p>
        <div class="stack"><button class="btn" data-action="feedback">${ic('chat')} Send feedback</button><button class="btn" data-action="tour-open">Take the tour again</button><button class="btn" data-action="goto" data-t="help">${ic('life')} Get help (crisis lines and tips)</button></div></div>`
  };
}

// ---------- feedback ----------
function openFeedback() {
  C.openModal(`<h2>Send feedback</h2>
    <p class="muted">Tell me what's confusing, broken or missing. It goes to the student who made Hourglass, and it is anonymous. Please don't include passwords or personal details.</p>
    <form data-form="feedback"><input type="hidden" name="type" value="Idea">
      <div class="dayq" role="group" aria-label="Type of feedback">${['Idea', 'Bug', 'Other'].map((t, i) => `<button type="button" class="chip ${i === 0 ? 'on' : ''}" data-action="fb-type" data-v="${t}">${t === 'Bug' ? 'Something broke' : t}</button>`).join('')}</div>
      <label for="fb-subj" style="margin-top:12px">Subject</label>
      <input id="fb-subj" name="subject" maxlength="80" placeholder="A few words, like &quot;Calendar is confusing&quot;" autocomplete="off" style="width:100%;padding:12px;border-radius:14px;border:1.5px solid var(--line);background:var(--card)">
      <label for="fb-msg" style="margin-top:12px">Your message</label>
      <textarea id="fb-msg" name="message" rows="5" maxlength="1000" required style="width:100%;padding:12px;border-radius:14px;border:1.5px solid var(--line);background:var(--card)"></textarea>
      <div class="stack"><button class="primary">${C.ic('send')} Send</button><button type="button" class="btn" data-action="close-modal">Cancel</button></div></form>`);
}

// ---------- study update for people who joined before check-ins existed ----------
// They agreed to share logs only, so they are asked once before check-ins are included.
export function maybeConsentUpdate() {
  const p = C.state.profile;
  if (!p || !p.consent || p.consentV >= 2 || !C.$('#modal').hidden) return;
  C.openModal(`<h2>Study update</h2>
    <p>You're sharing your logs with the Hourglass research study. Hourglass now has a weekly <b>stress check-in</b>.</p>
    <p>If you keep sharing, your check-in answers and mood will also be copied to the study under your random study code, never your name or User ID. Results are only reported as group totals.</p>
    <p>It's your choice. You can stop sharing any time in Settings, and the app works the same either way.</p>
    <div class="stack"><button class="primary" data-action="consent-update-yes">Keep sharing (logs and check-ins)</button><button class="btn" data-action="consent-update-no">Stop sharing</button></div>`);
}

// ---------- Monday pop-up ----------
// The first time the app is opened in a new week (Monday on), if the weekly summary is ready, offer it once.
export function maybeWeekPopup() {
  const { state } = C;
  if (!state.profile || !state.logs.length || !C.$('#modal').hidden || !checkinDue()) return;
  const k = 'hg_wkpop', mon = MON(todayISO());
  try { if (localStorage.getItem(k) === mon) return; localStorage.setItem(k, mon); } catch {}
  C.openModal(`<div class="tour"><div class="tem" aria-hidden="true">📊</div><h2>Your weekly summary is ready</h2>
    <p>See how last week went, Monday to Sunday, and do a 30-second stress check-in.</p>
    <div class="stack"><button class="primary" data-action="week-open">Open it</button><button class="btn" data-action="close-modal">Later</button></div></div>`);
}

// ---------- first-time tour ----------
const TOUR = [
  { e: '⌛', t: 'Welcome to Hourglass', b: 'Hourglass helps you see where your time goes and how you feel, so you can build calmer, more balanced days. Here is a 30-second tour.' },
  { e: '📝', t: 'Log your day', b: 'Each evening, tap Log and add how long you slept, studied and had free time. It takes about a minute, and logging every day builds a streak 🔥.' },
  { e: '📈', t: 'See your trends', b: 'The Sleep, Study and Free tabs turn your logs into simple graphs. Every Monday you also get a summary of your last week.' },
  { e: '💜', t: 'Check in on stress', b: 'Your Monday weekly summary includes 4 quick questions about how stressed you feel. If a week is rough, the Get help tab has people you can reach any time.' },
  { e: '🗓️', t: 'Plan and get reminded', b: 'Use To-do, Schedule and Calendar for your days, with reminders. The AI tab can add events and write emails for you. Turn on alerts in Settings so reminders work even when the app is closed.' },
  { e: '📱', t: 'Put it on your phone', b: 'On iPhone, tap Share, then Add to Home Screen. Only you can see your data. Use the speech-bubble button at the top any time to send feedback.' }
];
let tourStep = 0;
function drawTour() {
  const s = TOUR[tourStep], last = tourStep === TOUR.length - 1;
  C.openModal(`<div class="tour"><div class="tem" aria-hidden="true">${s.e}</div><h2>${esc(s.t)}</h2><p>${esc(s.b)}</p>
    <div class="dots" aria-label="Step ${tourStep + 1} of ${TOUR.length}">${TOUR.map((_, i) => `<i class="${i === tourStep ? 'on' : ''}"></i>`).join('')}</div>
    <div class="stack">${last ? '<button class="primary" data-action="tour-done">Start using Hourglass</button>' : '<button class="primary" data-action="tour-next">Next</button>'}
      <div class="row2">${tourStep > 0 ? '<button class="btn" data-action="tour-back">Back</button>' : ''}${last ? '' : '<button class="btn" data-action="tour-done">Skip</button>'}</div></div></div>`);
}
export function openTour() { tourStep = 0; drawTour(); }
// Shows the tour once, to accounts with no logs yet. People who already use the app are not interrupted.
export function maybeTour() {
  const { state } = C;
  if (!state.profile || state.profile.tourDone) return;
  if (state.logs.length > 0) { C.patchProfile({ tourDone: true }).catch(() => {}); return; }
  openTour();
}

// ---------- buttons and forms ----------
export const careActions = {
  'ck-pick': b => {
    const f = b.closest('form'), q = b.dataset.q === 'm' ? 'mood' : 'q' + b.dataset.q;
    f[q].value = b.dataset.v;
    b.parentElement.querySelectorAll('.ans').forEach(x => x.classList.toggle('on', x === b));
  },
  'consent-update-yes': async () => { C.closeModal(); await C.patchProfile({ consentV: 2 }); C.toast('Thank you. Your check-ins will be included.'); syncCheckins(); },
  'consent-update-no': async () => { C.closeModal(); await C.stopResearch(); },
  'weekly-off': async () => { await C.patchProfile({ weekly: { ...(C.state.profile.weekly || {}), on: false } }); C.toast('Monday alert turned off.'); C.afterNudge(); },
  'ck-hide': () => { ckHidden = true; renderWeek(); window.scrollTo({ top: 0 }); },
  'ck-show': () => { ckHidden = false; renderWeek(); },
  'ck-redo': () => { redoing = true; renderWeek(); },
  'ck-redo-cancel': () => { redoing = false; renderWeek(); window.scrollTo({ top: 0 }); }, // hides the questions again, keeping the saved answers
  'ck-del': b => {
    const d = b.dataset.d, c = checkins().find(x => x.date === d); if (!c) return;
    C.openModal(`<h2>Delete this check-in?</h2><p>${esc(fmtDate(d))} · ${c.score}/16. It will be removed from your app. It will <b>not</b> be removed from the research study if it was already shared.</p>
      <div class="stack"><button type="button" class="primary helpgo danger" data-action="ck-del-yes" data-d="${esc(d)}">Yes, delete it</button><button type="button" class="btn" data-action="close-modal">No, keep it</button></div>`);
  },
  'ck-del-yes': async b => {
    const d = b.dataset.d; C.closeModal(); redoing = false;
    await C.patchProfile({ checkins: checkins().filter(x => x.date !== d) });
    C.afterNudge(); renderWeek(); C.refreshLog && C.refreshLog();
    C.toast('Check-in deleted.');
  },
  'week-open': () => { C.closeModal(); C.setTab('week'); },
  'nudge-hide': b => { try { localStorage.setItem(dismissKey(b.dataset.k), '1'); } catch {} C.refreshLog(); },
  'nudge-off': async () => { await C.patchProfile({ nudge: { ...(C.state.profile.nudge || {}), on: false } }); C.toast('Nudge turned off.'); C.afterNudge(); },
  'help-ask': b => {
    const h = HELP[+b.dataset.i]; if (!h) return;
    C.openModal(`<h2>${esc(h.ask)}</h2><p>${h.note}</p>
      <div class="stack"><a class="primary helpgo ${h.danger ? 'danger' : ''}" href="${h.href}" data-action="close-modal">${esc(h.go)}</a><button type="button" class="btn" data-action="close-modal">No, go back</button></div>`);
  },
  feedback: () => openFeedback(),
  'fb-type': b => { const f = b.closest('form'); f.type.value = b.dataset.v; b.parentElement.querySelectorAll('.chip').forEach(x => x.classList.toggle('on', x === b)); },
  'tour-open': () => openTour(),
  'tour-next': () => { tourStep = Math.min(TOUR.length - 1, tourStep + 1); drawTour(); },
  'tour-back': () => { tourStep = Math.max(0, tourStep - 1); drawTour(); },
  'tour-done': async () => { C.closeModal(); if (!C.state.profile.tourDone) await C.patchProfile({ tourDone: true }).catch(() => {}); }
};
export const careForms = {
  checkin: async f => {
    const a = [0, 1, 2, 3].map(i => f['q' + i].value), mood = f.mood.value;
    if (!checkinDue() && !redoing) return C.toast('The check-in can only be done on Monday.');
    if (a.some(v => v === '') || mood === '') return C.toast('Please answer all 5 questions.');
    const answers = a.map(Number), c = { date: todayISO(), a: answers, score: pssScore(answers), mood: +mood };
    const list = [...checkins().filter(x => x.date !== c.date), c].sort((x, y) => x.date.localeCompare(y.date)).slice(-104);
    await C.patchProfile({ checkins: list });
    redoing = false;
    C.afterNudge(); // today's Monday alert is not needed once the check-in is done
    renderWeek();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    C.toast('Check-in saved ✓');
    syncCheckins();
  },
  weekly: async f => {
    const was = weeklyCfg(C.state.profile).on;
    await C.patchProfile({ weekly: { on: true, time: f.t.value } });
    C.toast(was ? 'Monday alert time saved ✓' : 'Monday alert is on ✓' + (C.state.pushOn ? '' : ' Turn on alerts for this device to receive it.'));
    C.afterNudge();
  },
  nudge: async f => {
    const was = !!C.state.profile.nudge?.on;
    await C.patchProfile({ nudge: { on: true, time: f.t.value } });
    C.toast(was ? 'Nudge time saved ✓' : 'Daily nudge is on ✓' + (C.state.pushOn ? '' : ' Turn on alerts for this device to receive it.'));
    C.afterNudge();
  },
  feedback: async f => {
    const message = f.message.value.trim();
    if (message.length < 3) return C.toast('Write a few words first.');
    if (!C.researchReady()) return C.toast("Feedback isn't connected yet.");
    const btn = f.querySelector('.primary'); btn.disabled = true;
    try {
      const j = await C.post({ action: 'feedback', type: f.type.value || 'Other', subject: f.subject.value.trim().slice(0, 80), message: message.slice(0, 1000), screen: C.state.tab, ts: new Date().toISOString() });
      if (j && j.ok) { C.closeModal(); C.toast('Thank you! Your feedback was sent.'); }
      else C.toast(j ? "Couldn't send that. Please try again later." : "Couldn't send. Check your connection and try again.");
    } finally { btn.disabled = false; }
  }
};
