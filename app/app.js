import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAuth, onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut,
  updatePassword, reauthenticateWithCredential, EmailAuthProvider, deleteUser
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  getFirestore, doc, getDoc, setDoc, updateDoc, deleteDoc, collection, onSnapshot, addDoc,
  serverTimestamp, getDocs, writeBatch, arrayUnion
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';
import { firebaseConfig, RESEARCH_URL, STUDY_KEY, ID_DOMAIN } from './config.js';
import {
  esc, pad, todayISO, addDays, fromISO, fmtDate, fmtHM, fmtTime12, normalizeId, validId, genCode, windowStats, nextOcc, validDay, occursOn, normRepeat, REPEATS
} from './util.js';
import { chartSVG } from './charts.js';
import { buildICS } from './ics.js';
import * as G from './google.js';
import * as AI from './ai.js';
import * as Plan from './plan.js';
import * as Rem from './reminders.js';
import * as Care from './care.js';
import * as Focus from './focus.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const ic = (n, cls = '') => `<svg class="i ${cls}" aria-hidden="true"><use href="#i-${n}"/></svg>`;

const CATS = {
  sleep: { label: 'Sleep', icon: 'moon', dateLabel: 'Date you woke up', ratingKey: 'Sleepiness', ratingQ: 'How sleepy did you feel this morning?', lo: '1 wide awake', hi: '10 very sleepy', blurb: 'How long you slept, and how sleepy you felt.' },
  work: { label: 'Study / Work', icon: 'work', dateLabel: 'Date', ratingKey: 'Productivity', ratingQ: 'How productive did you feel?', lo: '1 not at all', hi: '10 very productive', blurb: 'Homework, studying and work time.' },
  free: { label: 'Free time', icon: 'sun', dateLabel: 'Date', ratingKey: null, ratingQ: null, blurb: 'Time that was just yours.' }
};
const TABS = [
  { id: 'log', label: 'Log', long: 'Log your day', icon: 'log' },
  { id: 'focus', label: 'Focus', long: 'Focus timer', icon: 'timer', cat: 'work' },
  { id: 'recs', label: 'Recordings', long: 'Recordings', icon: 'film', cat: 'schedule' },
  { id: 'goals', label: 'Goals', long: 'Goals & bedtime', icon: 'target', cat: 'sleep' },
  { id: 'sleep', label: 'Sleep', long: 'Sleep trend', icon: 'moon', cat: 'sleep' },
  { id: 'work', label: 'Study', long: 'Study / Work trend', icon: 'work', cat: 'work' },
  { id: 'free', label: 'Free', long: 'Free time trend', icon: 'sun', cat: 'free' },
  { id: 'todo', label: 'To-do', long: 'To-do list', icon: 'todo', cat: 'todo' },
  { id: 'schedule', label: 'Schedule', long: 'Schedule', icon: 'clock', cat: 'schedule' },
  { id: 'calendar', label: 'Calendar', long: 'Calendar', icon: 'cal' },
  { id: 'ai', label: 'AI', long: 'AI assistant', icon: 'ai' },
  { id: 'help', label: 'Get help', long: 'Get help', icon: 'life', cat: 'rating' },
  { id: 'settings', label: 'Settings', long: 'Settings', icon: 'set' }
];
const SERVICES = {
  calendar: { name: 'Google Calendar', icon: 'cal', note: 'The assistant can read your calendar and add events and study sessions.' },
  gmail: { name: 'Gmail', icon: 'mail', note: 'The assistant can read and summarize your email, write emails for you to send, and tell you when someone replies.' },
  drive: { name: 'Google Drive', icon: 'drive', note: 'The assistant can read your Docs, Slides, Sheets, PDFs and Word files to make study material, and save new Docs.' }
};
const DEFAULT_ALERT = { time: '20:30', label: 'Time to log your day: sleep, study/work and free time.' };
const tzName = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

const state = {
  user: null, profile: null, logs: [], deadlines: [], alerts: [], todos: [], schedule: [], editingEvent: null, calOpen: false, pushOn: false,
  tab: 'log', cat: 'sleep', range: { sleep: '30', work: '30', free: '30' },
  calMonth: new Date(new Date().getFullYear(), new Date().getMonth(), 1), calSel: todayISO()
};

// ---------- small UI helpers ----------
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove("show"), Math.max(4200, msg.length * 70));
}
function openModal(html) {
  const m = $('#modal');
  m.innerHTML = `<div class="modal-card" role="dialog" aria-modal="true">${html}</div>`;
  m.hidden = false;
  m.querySelector('input,button')?.focus();
}
function closeModal() { $('#modal').hidden = true; $('#modal').innerHTML = ''; }
function show(view) {
  $('#boot').hidden = true;
  $('#auth').hidden = view !== 'auth';
  $('#app').hidden = view !== 'app';
}
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem('hg_theme', t); } catch {}
}
applyTheme((() => { try { return localStorage.getItem('hg_theme'); } catch { return null; } })() || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
const lsGet = k => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
const lsDel = k => { try { localStorage.removeItem(k); } catch {} };

// ---------- Firebase ----------
const configured = !String(firebaseConfig.apiKey).startsWith('PASTE');
let auth, db;
if (configured) {
  const fbApp = initializeApp(firebaseConfig);
  auth = getAuth(fbApp);
  db = getFirestore(fbApp);
}
const uref = () => doc(db, 'users', state.user.uid);
const logsCol = () => collection(db, 'users', state.user.uid, 'logs');
const dlCol = () => collection(db, 'users', state.user.uid, 'deadlines');
async function patchProfile(p) { await updateDoc(uref(), p); state.profile = { ...state.profile, ...p }; }

// ---------- research spreadsheet (only with consent) ----------
// Logs from students who said yes go to the Google Sheet in the project owner's Drive (apps-script.gs).
// Each item waits in a queue on the device until the sheet confirms it got it.
const researchReady = () => RESEARCH_URL && !String(RESEARCH_URL).startsWith('PASTE');
const qKey = () => 'hg_queue_' + state.user.uid;
const readQ = key => { try { return JSON.parse(localStorage.getItem(key) || '[]'); } catch { return []; } };
function sendResearch(item) {
  if (!state.user || !researchReady() || !state.profile?.consent) return;
  if (item.action === 'delete' && lsGet('hg_legacy') === '1') return; // an older sheet script would delete the row; keep the data
  const key = qKey();
  const q = readQ(key);
  q.push({ ...item, code: state.profile.participantCode, ts: new Date().toISOString() });
  lsSet(key, JSON.stringify(q));
  flushQueue();
}
// The live sheet script may still be an older version that used a slightly different key
// ("...ch7fa"). Try the current key first, then that one, and remember which works.
const LEGACY_KEY = STUDY_KEY + 'a';
async function postOnce(item, key) {
  const body = JSON.stringify({ ...item, key });
  try {
    const r = await fetch(RESEARCH_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body, redirect: 'follow' });
    return await r.json().catch(() => ({ ok: r.ok }));
  } catch {
    try { // some browsers hide the reply: send it without reading the reply
      await fetch(RESEARCH_URL, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body });
      return { ok: true, unconfirmed: true };
    } catch { return null; } // offline
  }
}
// Sends one item to the sheet script (trying the current key, then the older one). Returns the script's reply, or null when offline.
async function postKeyed(item) {
  const order = lsGet('hg_legacy') === '1' ? [LEGACY_KEY, STUDY_KEY] : [STUDY_KEY, LEGACY_KEY];
  let j = null;
  for (const key of order) {
    j = await postOnce(item, key);
    if (j === null) return null;
    if (j.error !== 'bad key') { lsSet('hg_legacy', key === LEGACY_KEY ? '1' : '0'); break; }
  }
  return j;
}
async function postResearch(item) {
  const j = await postKeyed(item);
  if (j === null) return false;
  const legacy = lsGet('hg_legacy') === '1';
  const accepted = j.ok || (legacy && j.error === 'bad entry'); // an old script doesn't know the "consent" action
  lsSet('hg_research_status', accepted ? `ok${legacy ? ' (older sheet script)' : ''} ${new Date().toLocaleString()}` : j.unconfirmed ? `sent (unconfirmed) ${new Date().toLocaleString()}` : `error: ${j.error}`);
  if (!accepted) console.warn('Research sheet did not accept a row:', j.error);
  return true; // a rejected row is a bug to fix, not something to retry forever
}
let flushing = false;
async function flushQueue() {
  if (flushing || !state.user || !researchReady()) return;
  flushing = true;
  const key = qKey();
  try {
    let q;
    while ((q = readQ(key)).length) {
      if (!(await postResearch(q[0]))) break;
      lsSet(key, JSON.stringify(readQ(key).slice(1)));
    }
  } finally { flushing = false; }
}
// Sends every existing log once, so logs saved before the sheet worked get copied too.
function backfillResearch() {
  const flag = 'hg_backfill_v2_' + state.user.uid;
  if (!state.profile?.consent || lsGet(flag)) return;
  sendResearch({ action: 'consent' });
  state.logs.forEach(l => sendResearch({ action: 'upsert', category: l.category, date: l.date, hours: l.hours, rating: l.rating ?? null }));
  lsSet(flag, '1');
}

// ---------- consent & password dialogs ----------
function askConsent() {
  return new Promise(resolve => {
    openModal(`
      <h2>Research consent</h2>
      <p>Hourglass is also a school research project about how students spend their time.</p>
      <p><b>If you say yes:</b> your sleep, study/work and free-time logs (hours, sleepiness and productivity ratings, and dates) <b>and your weekly stress check-in answers and mood</b> are copied to a private research spreadsheet. The spreadsheet uses a random study code, never your User ID, and we collect no name, email or school account. Results are only reported as group totals, so <b>your identity will not be disclosed</b>.</p>
      <p>Your calendar, emails, files and anything you ask the AI assistant are never shared.</p>
      <p><b>It's your choice.</b> The app works exactly the same if you say no. You can stop sharing any time in Settings. Logs and check-ins that were already shared stay in the study, anonymously, under your random code.</p>
      <label class="check"><input type="checkbox" id="c-age"> I'm 18 or older, or my parent/guardian says I can take part.</label>
      <div class="stack">
        <button class="primary" id="c-yes" disabled>I consent: share my logs and check-ins for research</button>
        <button class="btn" id="c-no">No thanks: keep my data private</button>
      </div>`);
    $('#c-age').addEventListener('change', e => { $('#c-yes').disabled = !e.target.checked; });
    $('#c-yes').onclick = () => { closeModal(); resolve(true); };
    $('#c-no').onclick = () => { closeModal(); resolve(false); };
  });
}
function askPassword(title, text) {
  return new Promise(resolve => {
    openModal(`<h2>${esc(title)}</h2><p>${esc(text)}</p>
      <label for="pw-ask">Your password</label><input id="pw-ask" type="password" autocomplete="current-password">
      <div class="stack"><button class="primary" id="pw-ok">Continue</button><button class="btn" id="pw-cancel">Cancel</button></div>`);
    $('#pw-ok').onclick = () => { const v = $('#pw-ask').value; closeModal(); resolve(v || null); };
    $('#pw-cancel').onclick = () => { closeModal(); resolve(null); };
  });
}

// ---------- auth ----------
let authMode = 'login';
function setAuthMode(m) {
  authMode = m;
  $$('[data-action="authmode"]').forEach(b => b.classList.toggle('on', b.dataset.mode === m));
  $('#confirm-row').hidden = m !== 'signup';
  $('#auth-hint').hidden = m !== 'signup';
  $('#auth-submit').textContent = m === 'signup' ? 'Create account' : 'Log in';
  $('#auth-error').textContent = '';
  $('#a-pw').autocomplete = m === 'signup' ? 'new-password' : 'current-password';
}
function authMessage(e) {
  switch (e.code) {
    case 'auth/email-already-in-use': return 'That User ID is already taken. Try another.';
    case 'auth/invalid-credential': case 'auth/user-not-found': case 'auth/wrong-password': return 'User ID or password is wrong.';
    case 'auth/weak-password': return 'Choose a stronger password (8+ characters).';
    case 'auth/network-request-failed': return 'No internet connection. Try again.';
    case 'auth/too-many-requests': return 'Too many tries. Wait a few minutes and try again.';
    case 'auth/operation-not-allowed': return 'Email/Password sign-in is not turned on in Firebase (SETUP.md step 1).';
    default: return 'Something went wrong. Please try again.';
  }
}
async function doAuth(form) {
  const err = $('#auth-error');
  err.textContent = '';
  if (!auth) { err.textContent = 'The app is not connected to its database yet (see SETUP.md).'; return; }
  const id = normalizeId(form.userid.value);
  const pw = form.password.value;
  if (!validId(id)) { err.textContent = 'User ID must be 3–20 letters, numbers, dots or underscores.'; return; }
  if (authMode === 'signup') {
    if (pw.length < 8) { err.textContent = 'Password must be at least 8 characters.'; return; }
    if (pw !== form.confirm.value) { err.textContent = 'The two passwords do not match.'; return; }
  }
  const btn = $('#auth-submit');
  btn.disabled = true;
  try {
    const email = `${id}@${ID_DOMAIN}`;
    if (authMode === 'signup') await createUserWithEmailAndPassword(auth, email, pw);
    else await signInWithEmailAndPassword(auth, email, pw);
    form.reset();
  } catch (e) { err.textContent = authMessage(e); } finally { btn.disabled = false; }
}

let unsubs = [];
function stopListeners() { unsubs.forEach(u => u()); unsubs = []; }

Plan.initPlan({ state, patchProfile: p => patchProfile(p), toast, onScheduleChange: () => { scheduleFeed(); scheduleQueue(); } });
Rem.initReminders();
Care.initCare({
  state, $, $$, ic, toast, openModal, closeModal, setTab: t => setTab(t), patchProfile: p => patchProfile(p), post: item => postKeyed(item), researchReady, stopResearch: () => stopResearch(),
  refreshLog: () => { if (state.tab === 'log') renderLogTop(); },
  afterNudge: () => { scheduleQueue(); if (state.tab === 'settings') renderSettings(); }
});
Focus.initFocus({ state, $, ic, toast, openModal, closeModal, patchProfile: p => patchProfile(p), saveLog: (c, d, h, r) => saveLog(c, d, h, r), addAlert: a => saveAlerts(a) });
AI.initAI({
  db, state, CATS, toast, openModal, closeModal, patchProfile: p => patchProfile(p),
  saveLog: (c, d, h, r) => saveLog(c, d, h, r),
  deleteLog: l => deleteLog(l),
  addDeadline: d => addDeadline(d),
  deleteDeadline: d => removeDeadline(d),
  setAlerts: a => saveAlerts(a),
  plan: Plan.api, planContext: () => Plan.planContext(),
  pushEnabled: () => state.pushOn,
  notify: (title, body) => notify(title, body),
  freshProfile: async () => (await getDoc(uref())).data(),
  markAI: () => { if (state.tab !== 'ai') $$('[data-tab="ai"]').forEach(b => b.classList.add('badge')); }
});

if (auth) {
  onAuthStateChanged(auth, async user => {
    stopListeners();
    if (!user) {
      state.user = null; state.profile = null; state.logs = []; state.deadlines = []; state.alerts = []; state.todos = []; state.schedule = [];
      AI.resetAI();
      setAuthMode('login');
      show('auth');
      return;
    }
    state.user = user;
    try {
      let snap = await getDoc(uref());
      if (!snap.exists() || typeof snap.data().consent !== 'boolean') {
        show('auth');
        const consent = await askConsent();
        await setDoc(uref(), {
          userId: user.email.split('@')[0], participantCode: snap.exists() && snap.data().participantCode ? snap.data().participantCode : genCode(),
          consent, consentV: consent ? 2 : 0, consentAt: serverTimestamp(), theme: document.documentElement.dataset.theme,
          displayName: '', linked: {}, createdAt: serverTimestamp()
        }, { merge: true });
        snap = await getDoc(uref());
      }
      state.profile = snap.data();
      state.todos = Array.isArray(state.profile.todos) ? state.profile.todos : [];
      state.schedule = Array.isArray(state.profile.schedule) ? state.profile.schedule : [];
      applyTheme(state.profile.theme || document.documentElement.dataset.theme);
      await loadAlerts();
      renderNav();
      show('app');
      startListeners();
      if (new URLSearchParams(location.search).get('week') === '1') { state.tab = 'week'; history.replaceState(null, '', location.pathname); } // opened from the Monday notification
      setTab(state.tab);
      flushQueue();
      Care.syncCheckins();
      checkPushOn();
      AI.loadAI();
    } catch (e) {
      console.error(e);
      toast('Could not load your account. Check your connection and refresh.');
    }
  });
} else {
  $('#boot').hidden = true;
  $('#setup-banner').hidden = false;
  show('auth');
  setAuthMode('login');
}

// ---------- push reminders for events and schedule blocks ----------
// The browser works out exactly when each reminder should fire and saves the list on the profile; the server sends what is due.
let queueTimer;
function scheduleQueue() { clearTimeout(queueTimer); queueTimer = setTimeout(syncQueue, 1500); }
async function syncQueue() {
  if (!state.profile || !(state.pushOn || (state.profile.subs || []).length)) return;
  const queue = [...Rem.buildQueue({ events: state.deadlines, schedule: state.schedule }), ...Care.nudgeQueue(state.logs, state.profile), ...Care.weeklyQueue(state.profile)].sort((a, b) => a.at - b.at).slice(0, 140);
  if (JSON.stringify(queue) === JSON.stringify(state.profile.queue || [])) return;
  try { await patchProfile({ queue }); } catch (e) { console.warn('reminder list not saved', e); }
}
let firstLogs = true;
let feedTimer;
function startListeners() {
  firstLogs = true;
  unsubs.push(onSnapshot(logsCol(), snap => {
    state.logs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    if (firstLogs) { firstLogs = false; backfillResearch(); Care.maybeTour(); Care.maybeConsentUpdate(); Care.maybeWeekPopup(); }
    renderData();
    if (state.profile?.nudge?.on) scheduleQueue(); // today's nudge is dropped once you have logged
  }, () => toast('Could not load your logs.')));
  unsubs.push(onSnapshot(dlCol(), snap => {
    state.deadlines = snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')));
    renderData();
    scheduleFeed();
    scheduleQueue();
  }, () => toast('Could not load your events.')));
}

// ---------- navigation ----------
function navHTML(side) {
  return TABS.map(t => `<button class="navb" role="tab" data-tab="${t.id}" ${t.cat ? `data-cat="${t.cat}"` : ''} aria-selected="${t.id === state.tab}">${ic(t.icon)}<span>${esc(side ? t.long : t.label)}</span></button>`).join('');
}
function renderNav() {
  $('#nav-side').innerHTML = navHTML(true);
  $('#nav-bottom').innerHTML = navHTML(false);
  $('#who').innerHTML = `<b>${esc(state.profile.displayName || state.profile.userId)}</b><span>@${esc(state.profile.userId)}</span>`;
  $('#topdate').textContent = new Date().toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}
function setTab(tab) {
  state.tab = tab;
  $$('[data-tab]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  $$('[role="tabpanel"]').forEach(p => { p.hidden = p.id !== 'tab-' + tab; });
  if (tab === 'log') { renderLogSkeleton(); renderLogTop(); renderLogForm(); renderLogList(); }
  else if (CATS[tab]) renderTrend(tab);
  else if (tab === 'calendar') renderCalendar();
  else if (tab === 'week') Care.renderWeek();
  else if (tab === 'focus') Focus.renderFocus();
  else if (tab === 'recs') Focus.renderRecs();
  else if (tab === 'goals') Focus.renderGoals();
  else if (tab === 'help') Care.renderHelp();
  else if (tab === 'todo') Plan.renderTodo();
  else if (tab === 'schedule') Plan.renderSchedule();
  else if (tab === 'ai') { $$('[data-tab="ai"]').forEach(b => b.classList.remove('badge')); const l = $('#ai-log'); l.scrollTop = l.scrollHeight; }
  else if (tab === 'settings') renderSettings();
  window.scrollTo({ top: 0 });
  $('#nav-bottom [aria-selected="true"]')?.scrollIntoView({ inline: 'center', block: 'nearest' });
}
function renderData() {
  if (state.tab === 'log') { renderLogTop(); renderLogList(); }
  else if (CATS[state.tab]) renderTrend(state.tab);
  else if (state.tab === 'calendar') renderCalendar();
  else if (state.tab === 'week') Care.refreshSummary();
  else if (state.tab === 'goals') Focus.renderGoals();
}

// ---------- log tab ----------
const todayLog = c => state.logs.find(l => l.id === `${c}_${todayISO()}`);
function renderLogSkeleton() {
  if ($('#log-top')) return;
  $('#tab-log').innerHTML = '<div id="log-top"></div><div id="log-form"></div><div id="log-list"></div>';
}
function greeting() {
  const h = new Date().getHours();
  return h < 5 ? 'Still up' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}
function renderLogTop() {
  const name = (state.profile.displayName || '').split(' ')[0];
  const done = Object.keys(CATS).filter(c => todayLog(c)).length;
  $('#log-top').innerHTML = `
    <div class="hello"><p class="eyebrow">${esc(new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }))}</p>
      <h2>${greeting()}${name ? ', ' + esc(name) : ''}</h2>
      <p>${done === 3 ? 'All three logged for today. Nice work!' : done === 0 ? 'Log your day in under a minute.' : `${done} of 3 logged today. Keep going!`}</p></div>
    ${Care.logTopHTML(state.logs)}
    <div class="tiles">${Object.entries(CATS).map(([k, c]) => {
      const l = todayLog(k);
      return `<button class="tile ${state.cat === k ? 'sel' : ''}" data-cat="${k}" data-action="cat" data-c="${k}"><span class="ti">${ic(c.icon)}</span><b class="${l ? 'done' : ''}">${l ? esc(fmtHM(l.hours)) : '—'}</b><small>${esc(c.label)}${l ? ' ✓' : ''}</small></button>`;
    }).join('')}</div>`;
}
function renderLogForm() {
  const c = CATS[state.cat];
  const date = $('#f-date')?.value || todayISO();
  $('#log-form').innerHTML = `
    <form data-form="log" class="card formcard" data-cat="${state.cat}">
      <div class="formhead"><span class="ti">${ic(c.icon)}</span><div><h3>Log ${esc(c.label.toLowerCase())}</h3><p class="muted">${esc(c.blurb)}</p></div></div>
      <label for="f-date">${esc(c.dateLabel)}</label>
      <input id="f-date" type="date" name="date" value="${esc(date)}" max="${todayISO()}" required>
      <div class="dayq"><button type="button" class="chip" data-action="day" data-d="0">Today</button><button type="button" class="chip" data-action="day" data-d="-1">Yesterday</button></div>
      <div class="row big" style="margin-top:6px">
        <div><label for="f-h">Hours</label><input id="f-h" name="h" type="number" min="0" max="24" step="1" inputmode="numeric" placeholder="0"></div>
        <div><label for="f-m">Minutes</label><input id="f-m" name="m" type="number" min="0" max="59" step="1" inputmode="numeric" placeholder="0"></div>
      </div>
      ${c.ratingQ ? `<div class="ratebox"><label>${esc(c.ratingQ)} <span class="muted">(optional)</span></label>
        <input type="hidden" name="rating" value="">
        <div class="scale" role="group" aria-label="${esc(c.ratingKey)}">${Array.from({ length: 10 }, (_, i) => `<button type="button" data-action="rate" data-v="${i + 1}" aria-label="${i + 1}">${i + 1}</button>`).join('')}</div>
        <div class="scalehint"><span>${esc(c.lo)}</span><span>${esc(c.hi)}</span></div></div>
        <p class="muted ratelock" hidden>You didn't work, so there is no productivity to rate.</p>` : ''}
      <p class="muted" id="f-note" style="margin-top:12px"></p>
      <button class="primary">${ic('check')} Save</button>
    </form>`;
  prefillLog();
}
// Study / Work: 0 hours and 0 minutes means no productivity, so the rating is blocked out (and cleared).
function syncRatingLock(f) {
  if (!f || state.cat !== 'work' || !f.rating) return;
  const typed = f.h.value !== '' || f.m.value !== '';
  const none = typed && (+f.h.value || 0) === 0 && (+f.m.value || 0) === 0;
  if (none) setRating(f, 0);
  const box = f.querySelector('.ratebox'), note = f.querySelector('.ratelock');
  if (box) { box.style.opacity = none ? '.4' : ''; box.style.pointerEvents = none ? 'none' : ''; box.setAttribute('aria-disabled', none ? 'true' : 'false'); box.querySelectorAll('button').forEach(b => { b.disabled = none; }); }
  if (note) note.hidden = !none;
}
function setRating(f, v) {
  if (!f.rating) return;
  f.rating.value = v || '';
  $$('.scale button', f).forEach(b => b.classList.toggle('on', +b.dataset.v === +v));
}
function prefillLog() {
  const f = $('#log-form form');
  if (!f) return;
  const ex = state.logs.find(l => l.id === `${state.cat}_${f.date.value}`);
  if (ex) {
    const t = Math.round(ex.hours * 60);
    f.h.value = Math.floor(t / 60); f.m.value = t % 60;
    setRating(f, ex.rating);
  }
  syncRatingLock(f);
  $('#f-note').textContent = ex ? 'You already logged this day. Saving will update it.' : '';
}
function renderLogList() {
  const c = CATS[state.cat];
  const rows = state.logs.filter(l => l.category === state.cat).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 60);
  $('#log-list').innerHTML = `<div class="card" data-cat="${state.cat}"><h3>${ic(c.icon)} Your ${esc(c.label.toLowerCase())} logs</h3>${rows.length
    ? rows.map(l => `<div class="logrow"><div><b>${esc(fmtDate(l.date))}</b>: ${esc(fmtHM(l.hours))}${c.ratingKey && l.rating != null ? `<small>${esc(c.ratingKey)} ${l.rating}/10</small>` : ''}</div><button class="icon-btn" data-action="del-log" data-id="${esc(l.id)}" aria-label="Delete log for ${esc(fmtDate(l.date))}">${ic('trash', 'sm')}</button></div>`).join('')
    : `<div class="empty">${ic('chart')}<p>Nothing logged yet.</p></div>`}</div>`;
}
async function saveLog(cat, date, hours, rating) {
  if (cat === 'work' && hours === 0) rating = null; // no work, no productivity
  await setDoc(doc(logsCol(), `${cat}_${date}`), { category: cat, date, hours, rating: rating ?? null, updatedAt: serverTimestamp() });
  sendResearch({ action: 'upsert', category: cat, date, hours, rating: rating ?? null });
}
// Deleting a log removes it from the app. In the research sheet the row is kept and only marked
// "Deleted in app", so data that was already collected is never lost.
async function deleteLog(l) {
  await deleteDoc(doc(logsCol(), l.id));
  sendResearch({ action: 'delete', category: l.category, date: l.date });
}

// ---------- trend tabs ----------
function renderTrend(cat) {
  const c = CATS[cat];
  const today = todayISO();
  const pts = state.logs.filter(l => l.category === cat);
  const range = state.range[cat];
  const stats = windowStats(pts, range === 'all' ? null : +range, today);
  const rangeBtns = [['7', '7 days'], ['30', '30 days'], ['all', 'All time']].map(([v, t]) => `<button class="${range === v ? 'on' : ''}" data-action="range" data-cat="${cat}" data-range="${v}">${t}</button>`).join('');
  const hoursSVG = chartSVG({ points: pts, range, today, field: 'hours', tone: cat, label: `${c.label} hours per day` });
  const rateSVG = c.ratingKey ? chartSVG({ points: pts, range, today, field: 'rating', tone: 'rating', label: `${c.ratingKey} per day` }) : '';
  const win = pts.filter(p => range === 'all' || (p.date >= addDays(today, -(+range - 1)) && p.date <= today)).sort((a, b) => b.date.localeCompare(a.date));
  const insight = cat === 'sleep' && stats.avgHours != null
    ? (stats.avgHours < 8 ? `Teens need about 8–10 hours of sleep. You average ${fmtHM(stats.avgHours)}, so there's room to sleep a bit more.` : `You average ${fmtHM(stats.avgHours)}, which is in the healthy 8–10 hour range for teens. Nice.`) : '';
  $('#tab-' + cat).innerHTML = `
    <div class="pagehead" data-cat="${cat}"><span class="ico">${ic(c.icon)}</span><div><h2>${esc(c.label)}</h2><p>${esc(c.blurb)}</p></div></div>
    <div class="seg" role="group" aria-label="Time range">${rangeBtns}</div>
    <div class="stats" data-cat="${cat}">
      <div class="stat"><b>${stats.avgHours == null ? '–' : esc(fmtHM(stats.avgHours))}</b><span>Average per day</span></div>
      <div class="stat"><b>${stats.count}</b><span>Days logged</span></div>
      ${c.ratingKey ? `<div class="stat" data-cat="rating"><b>${stats.avgRating == null ? '–' : stats.avgRating.toFixed(1)}</b><span>Avg ${esc(c.ratingKey.toLowerCase())} /10</span></div>` : '<div class="stat"><b>' + (pts.length) + '</b><span>Total days</span></div>'}
    </div>
    ${insight ? `<div class="insight" data-cat="${cat}">${ic('info')}<span>${esc(insight)}</span></div>` : ''}
    ${hoursSVG ? `<div class="card chartwrap"><h3>Hours per day</h3>${hoursSVG}</div>` : `<div class="card"><div class="empty">${ic('chart')}<p>No ${esc(c.label.toLowerCase())} logs in this range yet.</p><button class="btn small" style="margin-top:10px" data-action="goto" data-t="log">Add a log</button></div></div>`}
    ${rateSVG ? `<div class="card chartwrap"><h3>${esc(c.ratingKey)} (1–10)</h3>${rateSVG}</div>` : ''}
    ${win.length ? `<details><summary>Show as a table</summary><table><thead><tr><th>Date</th><th>Time</th>${c.ratingKey ? `<th>${esc(c.ratingKey)}</th>` : ''}</tr></thead><tbody>${win.map(l => `<tr><td>${esc(fmtDate(l.date))}</td><td>${esc(fmtHM(l.hours))}</td>${c.ratingKey ? `<td>${l.rating ?? '–'}</td>` : ''}</tr>`).join('')}</tbody></table></details>` : ''}`;
}

// ---------- calendar ----------
// Empties the add-event form (looks the fields up fresh: the page may have re-drawn itself while the event was saving).
function resetEventForm() {
  for (const id of ['#d-title', '#d-time', '#d-repeat']) { const el = $(id); if (el) el.value = ''; }
  document.querySelectorAll('#ev-form input[name=gcal], #ev-form input[name=apple]').forEach(c => { c.checked = true; });
  $('#ev-rem')?.remove(); // the next draw starts the reminders from your defaults again
}
function renderCalendar() {
  const L = state.profile.linked || {};
  const y = state.calMonth.getFullYear(), m = state.calMonth.getMonth();
  const offset = new Date(y, m, 1).getDay();
  const dim = new Date(y, m + 1, 0).getDate();
  const today = todayISO();
  const has = new Set();
  for (const d of state.deadlines) for (let n = 1; n <= dim; n++) { const iso = `${y}-${pad(m + 1)}-${pad(n)}`; if (occursOn(d, iso)) has.add(iso); }
  let cells = ['S', 'M', 'T', 'W', 'T', 'F', 'S'].map(d => `<div class="dow">${d}</div>`).join('');
  for (let i = 0; i < offset; i++) cells += '<button class="day blank" tabindex="-1" aria-hidden="true"></button>';
  for (let d = 1; d <= dim; d++) {
    const iso = `${y}-${pad(m + 1)}-${pad(d)}`;
    cells += `<button class="day ${iso === today ? 'today' : ''} ${iso === state.calSel ? 'sel' : ''}" data-action="cal-pick" data-date="${iso}" aria-label="${esc(fmtDate(iso))}${has.has(iso) ? ', has an event' : ''}">${d}${has.has(iso) ? '<span class="dot"></span>' : ''}</button>`;
  }
  const row = ({ d, on }) => {
    const dt = fromISO(on);
    const soon = on >= today && on <= addDays(today, 3);
    return `<div class="dl ${soon ? 'soon' : ''}"><div class="when"><b>${dt.getDate()}</b><span>${dt.toLocaleDateString(undefined, { month: 'short' })}</span></div><div><b>${esc(d.title)}</b><small>${esc(fmtDate(on))}${d.time ? ' · ' + esc(fmtTime12(d.time)) : ''}${REPEATS[d.repeat] ? ' · ' + REPEATS[d.repeat].label : ''}</small>${Array.isArray(d.reminders) && d.reminders.length ? `<small class="remnote">🔔 ${esc(Rem.summary(d.reminders, d.time ? 'event' : 'allday'))}</small>` : ''}</div><button class="icon-btn" data-action="edit-event" data-id="${esc(d.id)}" aria-label="Edit ${esc(d.title)}">${ic('edit', 'sm')}</button><button class="icon-btn" data-action="del-deadline" data-id="${esc(d.id)}" aria-label="Delete ${esc(d.title)}">${ic('trash', 'sm')}</button></div>`;
  };
  const withOn = state.deadlines.map(d => ({ d, on: nextOcc(d, today) }));
  const up = withOn.filter(x => x.on && x.on >= today).sort((a, b) => (a.on + (a.d.time || '')).localeCompare(b.on + (b.d.time || '')));
  const old = withOn.filter(x => !x.on || x.on < today).slice(-5).reverse().map(x => ({ d: x.d, on: x.on || x.d.date }));
  // Tap a day: the calendar grows to list that day's events (nothing extra when there are none).
  const dayEvents = state.calOpen ? state.deadlines.filter(d => occursOn(d, state.calSel)).sort((a, b) => (a.time || '').localeCompare(b.time || '')) : [];
  const dayPanel = dayEvents.length ? `<div class="dayevents"><h4>${esc(fromISO(state.calSel).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }))} · ${dayEvents.length} event${dayEvents.length === 1 ? '' : 's'}</h4>${dayEvents.map(d => row({ d, on: state.calSel })).join('')}</div>` : '';
  // Keep what the student is typing if the list refreshes while the form is open. (Editing an event starts from that event.)
  const ed = state.editingEvent ? state.deadlines.find(x => x.id === state.editingEvent) : null;
  const oldBox = $('#ev-rem');
  const keep = ed && !oldBox ? { t: ed.title, date: ed.date, time: ed.time || '', rep: ed.repeat || '' } : { t: $('#d-title')?.value || '', date: $('#d-date')?.value || state.calSel, time: $('#d-time')?.value || '', rep: $('#d-repeat')?.value || '' };
  const kind = keep.time ? 'event' : 'allday';
  const remList = oldBox ? Rem.read(oldBox) : ed ? (Array.isArray(ed.reminders) ? ed.reminders : [kind === 'event' ? 30 : 900]) : Rem.defaultsFor(state.profile, kind);
  $('#tab-calendar').innerHTML = `
    <div class="pagehead"><span class="ico">${ic('cal')}</span><div><h2>Calendar</h2><p>Events and due dates.</p></div></div>
    <div class="card"><div class="calhead"><button class="icon-btn" data-action="cal-prev" aria-label="Previous month">${ic('left')}</button>
      <b>${esc(state.calMonth.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }))}</b>
      <span><button class="btn small" data-action="cal-today">Today</button> <button class="icon-btn" style="display:inline-grid;vertical-align:middle" data-action="cal-next" aria-label="Next month">${ic('right')}</button></span></div>
      <div class="cal">${cells}</div>${dayPanel}</div>
    <form data-form="deadline" class="card" id="ev-form"><h3>${ic(ed ? 'edit' : 'plus')} ${ed ? 'Edit event' : 'Add an event'}</h3>
      <label for="d-title">What is the event?</label><input id="d-title" name="title" maxlength="100" placeholder="Bio test, soccer practice, dentist…" value="${esc(keep.t)}" required>
      <div class="row"><div><label for="d-date">Date</label><input id="d-date" type="date" name="date" value="${esc(keep.date || state.calSel)}" required></div>
      <div><label for="d-time">Time (optional)</label><input id="d-time" type="time" name="time" value="${esc(keep.time)}"></div></div>
      <label for="d-repeat">Repeat</label><select id="d-repeat" name="repeat"><option value="">Doesn't repeat</option><option value="biweekly" ${keep.rep === 'biweekly' ? 'selected' : ''}>Every 2 weeks (biweekly)</option><option value="monthly" ${keep.rep === 'monthly' ? 'selected' : ''}>Every month on this day</option><option value="yearly" ${keep.rep === 'yearly' ? 'selected' : ''}>Every year on this date</option></select>
      <label>Reminders <span class="muted">(you can add several)</span></label>
      ${Rem.pickerHTML('ev-rem', remList, kind)}
      <p class="muted" style="margin-top:6px">Alerts come from this app${L.calendar ? ', Google Calendar' : ''}${state.profile?.calToken ? ' and Apple Calendar' : ''}.</p>
      ${L.calendar && !ed ? '<label class="check"><input type="checkbox" name="gcal" checked> Also add a copy to my Google Calendar</label>' : ''}
      ${state.profile?.calToken && !ed ? '<label class="check"><input type="checkbox" name="apple" checked> Also add a copy to my Apple Calendar</label>' : ''}
      <button class="primary">${ic(ed ? 'check' : 'plus')} ${ed ? 'Save changes' : 'Add event'}</button>
      ${ed ? '<button type="button" class="btn" style="margin-top:10px;width:100%" data-action="edit-event-cancel">Cancel</button>' : ''}</form>
    <div class="card"><h3>Upcoming</h3>${up.length ? up.map(row).join('') : `<div class="empty">${ic('cal')}<p>No upcoming events.</p></div>`}</div>
    ${old.length ? `<div class="card"><h3>Past</h3>${old.map(row).join('')}</div>` : ''}
    <p class="muted" style="text-align:center">Want these on your iPhone? Settings → Apple Calendar.</p>`;
}
async function addDeadline({ title, date, time, gcal, reminders, apple = true, repeat = '' }) {
  const rem = Rem.norm(Array.isArray(reminders) ? reminders : Rem.defaultsFor(state.profile, time ? 'event' : 'allday'));
  const ref = await addDoc(dlCol(), { title, date, time: time || '', reminders: rem, apple: apple !== false, repeat: normRepeat(repeat), createdAt: serverTimestamp() });
  if (gcal) {
    const ev = await G.addCalendarEvent({ title, date, time, reminders: rem, repeat });
    if (ev && ev.id) await updateDoc(ref, { gcalId: ev.id }).catch(() => {}); // remember it so deleting here deletes it there too
  }
}
// Saves changes to an event here and, if it is also in Google Calendar, there too.
async function updateEvent(d, { title, date, time, reminders, apple, repeat = '' }) {
  const rem = Rem.norm(reminders);
  await updateDoc(doc(dlCol(), d.id), { title, date, time: time || '', reminders: rem, repeat: normRepeat(repeat), ...(apple === undefined ? {} : { apple }) });
  if (d.gcalId && state.profile?.linked?.calendar) await G.updateCalendarEvent(d.gcalId, { title, date, time, reminders: rem, repeat: normRepeat(repeat) });
}
// Deletes an event here and, if it was copied to Google Calendar, there too.
// Returns what happened to the Google Calendar copy: 'none' | 'deleted' | 'not linked' | 'failed: ...'.
async function removeDeadline(d) {
  let gcal = 'none';
  const linked = !!state.profile?.linked?.calendar;
  if (d.gcalId && !linked) gcal = 'not linked';
  else if (linked) {
    try {
      const id = d.gcalId || (await G.findDeadlineEvent(d.title, d.date));
      if (id) { await G.deleteCalendarEvent(id); gcal = 'deleted'; }
    } catch (e) { gcal = 'failed: ' + (e.message || e); }
  }
  await deleteDoc(doc(dlCol(), d.id));
  return gcal;
}
// Which calendars hold a copy of this event (for the delete message): "Google Calendar", "Apple Calendar", "Google Calendar and Apple Calendar" or ''.
const copiesOf = d => [state.profile?.linked?.calendar ? 'Google Calendar' : '', state.profile?.calToken && d.apple !== false ? 'Apple Calendar' : ''].filter(Boolean).join(' and ');
const gcalNote = (r, d) => { const a = d && state.profile?.calToken && d.apple !== false ? ' It will also disappear from Apple Calendar when it next refreshes.' : ''; return gcalNote0(r) + (r === 'failed' || r.startsWith('failed') ? '' : a); };
const gcalNote0 = r => (r === 'not linked' ? "Deleted here. It's still in your Google Calendar because Google Calendar isn't linked in Settings."
  : r.startsWith('failed') ? `Deleted here, but I couldn't remove it from Google Calendar (${r.slice(8)}).` : r === 'deleted' ? 'Deleted here and from your Google Calendar.' : 'Deleted.');

// ---------- reminder alerts (push notifications that work when the app is closed) ----------
// Everything lives on the student's own profile document, so no extra database setup is needed.
async function loadAlerts() {
  if (Array.isArray(state.profile.alerts)) { state.alerts = state.profile.alerts; return; }
  state.alerts = [{ ...DEFAULT_ALERT, time: state.profile.reminderTime || DEFAULT_ALERT.time }];
  try { await patchProfile({ alerts: state.alerts, tz: tzName() }); } catch (e) { console.warn('alerts', e); }
}
async function saveAlerts(alerts) {
  // Several alerts may share a time (different messages); only exact duplicates (same time and same message) are merged.
  const clean = [...new Map(alerts.filter(a => /^\d{2}:\d{2}$/.test(a.time)).map(a => [a.time + '|' + (a.label || ''), a])).values()].sort((a, b) => a.time.localeCompare(b.time));
  await patchProfile({ alerts: clean, tz: tzName() });
  state.alerts = clean;
  if (state.tab === 'settings') renderSettings();
}
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const swReg = () => navigator.serviceWorker.register('sw.js', { scope: './' });
async function saveSub(sub) {
  await updateDoc(uref(), { subs: arrayUnion(JSON.parse(JSON.stringify(sub))), tz: tzName() });
}
async function checkPushOn() {
  state.pushOn = false;
  if (!pushSupported() || Notification.permission !== 'granted') return;
  try {
    await swReg();
    const reg = await navigator.serviceWorker.ready; // wait until the service worker is running; checking too early can wrongly say "no subscription"
    let sub = await reg.pushManager.getSubscription();
    if (!sub) { // permission was already given but the phone dropped the subscription (it happens): quietly make a new one
      const kr = await fetch('/api/push-key'); const kj = await kr.json().catch(() => ({}));
      if (kr.ok && kj.key) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(kj.key) });
    }
    state.pushOn = !!sub;
    if (sub) { await saveSub(sub); scheduleQueue(); }
  } catch (e) { console.warn('alerts check', e); }
  if (state.tab === 'settings') renderSettings();
}
const b64ToBytes = s => { const p = '='.repeat((4 - (s.length % 4)) % 4); const raw = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(raw, c => c.charCodeAt(0)); };
async function enablePush() {
  if (isIOS() && !isStandalone()) {
    openModal(`<h2>One step first on iPhone</h2><p>Apple only allows alerts for apps on your Home Screen.</p><ol><li>Tap the <b>Share</b> button in Safari.</li><li>Choose <b>Add to Home Screen</b>.</li><li>Open Hourglass from your Home Screen, log in, and turn on alerts here again.</li></ol><button class="primary" data-action="close-modal">Got it</button>`);
    return;
  }
  if (!pushSupported()) return toast('This browser does not support alerts. Try Chrome, Edge, Firefox or Safari.');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return toast('Alerts were blocked. Allow notifications for this site in your browser settings.');
  const kr = await fetch('/api/push-key');
  const kj = await kr.json().catch(() => ({}));
  if (!kr.ok) throw new Error(kj.error || 'Alerts are not set up on the server yet (SETUP.md, step 5).');
  const reg = await swReg();
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(kj.key) });
  await saveSub(sub);
  state.pushOn = true;
  scheduleQueue();
  toast('Alerts are on for this device.');
  renderSettings();
}
// Sends a test alert and checks whether it really reached THIS device, so a failure says where to look.
async function testPush() {
  const token = await state.user.getIdToken();
  const sw = navigator.serviceWorker;
  let stop = () => {};
  const arrived = new Promise(res => { // the service worker tells the page when an alert comes in
    const h = ev => { if (String(ev.data?.hgPush || '').startsWith('hg-test-')) { stop(); res(true); } };
    const t = setTimeout(() => { stop(); res(false); }, 12000);
    stop = () => { clearTimeout(t); sw?.removeEventListener('message', h); };
    sw?.addEventListener('message', h);
  });
  const r = await fetch('/api/push-test', { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { stop(); return toast(j.error || 'Could not send a test alert.'); }
  if (!j.sent) { stop(); return toast("The test alert couldn't be delivered. Turn alerts off and on again, or log out and back in."); }
  toast('Test alert sent. Waiting for it to reach this device…');
  const got = await arrived;
  toast(got
    ? "It reached this device ✓. If you didn't see a banner, your computer is hiding it: check its notification settings (on a Mac, also 'Google Chrome Helper (Alerts)') and Do Not Disturb or Focus."
    : "The server sent it, but it didn't reach this device. Keep the browser open (don't quit it), try another Wi-Fi (school or work networks often block alerts), then try again.");
}
async function notify(title, body) {
  if (Focus.running()) return; // alerts are muted during a focus session
  if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
    try { const reg = await swReg(); await reg.showNotification(title, { body, icon: 'icon-192.png', tag: 'hg-reply' }); return; } catch {}
  }
  toast(title);
}
function downloadReminderICS(time) {
  const [hh, mm] = time.split(':');
  const d = new Date();
  const start = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${hh}${mm}00`;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Hourglass//EN', 'BEGIN:VEVENT', `UID:hourglass-reminder-${Date.now()}@hourglass`, `DTSTAMP:${stamp}`, `DTSTART:${start}`, 'DURATION:PT15M', 'RRULE:FREQ=DAILY', 'SUMMARY:Hourglass: log your day', 'DESCRIPTION:Log your sleep\\, study time and free time.', 'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Log your day', 'TRIGGER:PT0M', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
  a.download = 'hourglass-reminder.ics';
  document.body.appendChild(a); a.click(); a.remove();
}

// ---------- Apple Calendar (free): a private subscription link ----------
function randomToken() { const b = new Uint8Array(24); crypto.getRandomValues(b); return [...b].map(x => x.toString(16).padStart(2, '0')).join(''); }
async function writeFeed() {
  const t = state.profile?.calToken;
  if (!t) return;
  await setDoc(doc(db, 'feeds', t), { uid: state.user.uid, ics: buildICS(state.deadlines, state.schedule), updatedAt: serverTimestamp() });
}
function scheduleFeed() {
  if (!state.profile?.calToken) return;
  clearTimeout(feedTimer);
  feedTimer = setTimeout(() => writeFeed().catch(e => console.warn('calendar feed', e)), 700);
}
async function calFeedUrl(proto = 'webcal') {
  if (!state.profile.calToken) await patchProfile({ calToken: randomToken() });
  try { await writeFeed(); }
  catch (e) { console.warn(e); throw new Error('Could not create the calendar link. Publish the new Firebase rules first (SETUP.md, step 1).'); }
  return `${proto}://${location.host}/api/calendar?token=${state.profile.calToken}`;
}

// ---------- settings ----------
function renderSettings() {
  const p = state.profile, L = p.linked || {};
  const theme = document.documentElement.dataset.theme;
  const notes = AI.getNotes();
  const admin = new URLSearchParams(location.search).has('admin'); // owner-only diagnostics
  const status = admin ? lsGet('hg_research_status') : null;
  $('#tab-settings').innerHTML = `
    <div class="pagehead"><span class="ico">${ic('set')}</span><div><h2>Settings</h2><p>Signed in as @${esc(p.userId)}</p></div></div>

    <p class="setgrp">You</p>
    <div class="card"><h3>${ic('user')} Your name</h3>
      <p class="muted">The assistant uses this to sign your emails (for example "Priya Shah").</p>
      <form data-form="name"><div class="row" style="margin-top:8px"><input name="name" maxlength="60" value="${esc(p.displayName || '')}" autocomplete="name" aria-label="Your name"><button class="primary">Save</button></div></form></div>
    <div class="card"><h3>Appearance</h3><div class="seg" role="group" aria-label="Theme">
      <button class="${theme === 'light' ? 'on' : ''}" data-action="theme" data-t="light">☀️ Light</button>
      <button class="${theme === 'dark' ? 'on' : ''}" data-action="theme" data-t="dark">🌙 Dark</button></div></div>

    <p class="setgrp">Reminders</p>
    <div class="card"><h3>${ic('bell')} Reminder alerts</h3>
      <p class="muted">Add as many as you like. The first one is your nightly reminder to log sleep, homework/study time and free time.</p>
      <form data-form="alerts">
        ${state.alerts.map((a, i) => `<div class="alertrow"><input type="time" name="t${i}" value="${esc(a.time)}" aria-label="Alert time" required><input name="l${i}" value="${esc(a.label || '')}" maxlength="120" placeholder="Message" aria-label="Alert message"><button type="button" class="icon-btn" data-action="alert-del" data-i="${i}" aria-label="Remove alert">${ic('trash', 'sm')}</button></div>`).join('') || '<p class="muted">No alerts yet.</p>'}
        <div class="row" style="margin-top:12px"><button type="button" class="btn" data-action="alert-add">${ic('plus', 'sm')} Add an alert</button><button class="primary">Save alerts</button></div>
      </form>
      <div class="stack">
        ${state.pushOn
          ? `<p class="okline">${ic('check', 'sm')} Alerts are on for this device, even when the app is closed.</p><button class="btn" data-action="push-test">Send me a test alert</button>`
          : `<button class="primary" style="margin-top:4px" data-action="push-on">${ic('bell')} Turn on alerts for this device</button>`}
        ${isIOS() && !isStandalone() ? '<p class="muted">On iPhone, add Hourglass to your Home Screen first (Share → Add to Home Screen).</p>' : ''}
        <button class="btn" data-action="ics">Add the reminder to my phone's calendar</button>
      </div></div>

    ${Care.settingsHTML().nudge}
    ${Care.settingsHTML().weekly}

    <div class="card"><h3>${ic('bell')} Event and schedule reminders</h3>
      <p class="muted">The reminders new events and schedule blocks start with. You can change them on each one, and add several, like in a real calendar.</p>
      <label>New events that have a time</label>${Rem.pickerHTML('def-event', Rem.defaultsFor(p, 'event'), 'event')}
      <label>New all-day events</label>${Rem.pickerHTML('def-allday', Rem.defaultsFor(p, 'allday'), 'allday')}
      <label>New schedule blocks</label>${Rem.pickerHTML('def-block', Rem.defaultsFor(p, 'block'), 'block')}
      <p class="muted" style="margin-top:8px">Reminders on events and schedule blocks are also sent to Google Calendar and Apple Calendar (when you add a copy there).</p></div>

    <p class="setgrp">Connections</p>
    <div class="card"><h3>Linked Google accounts</h3>
      <p class="muted">Optional. Link these so the assistant can use them when it needs to. You can unlink any time.</p>
      ${Object.entries(SERVICES).map(([k, s]) => `<div class="svcrow"><div class="si">${ic(s.icon)}</div><div><b>${esc(s.name)}</b><small>${esc(s.note)}</small></div>
        ${L[k] ? `<button class="btn small danger" data-action="unlink" data-svc="${k}">Unlink</button>` : `<button class="btn small" data-action="link" data-svc="${k}">Link</button>`}</div>`).join('')}
      ${L.gmail ? `<div class="svcrow" style="margin-top:10px"><div class="si">${ic('bell')}</div><div><b>Email reply alerts when the app is closed</b><small>${p.gmailBg ? 'On: you get a notification when someone replies to an email you sent from Hourglass.' : 'Get a notification when someone replies to an email you sent from Hourglass, even when the app is closed. This lets Hourglass read only the replies to those emails.'}</small></div>
        ${p.gmailBg ? '<button class="btn small danger" data-action="mail-bg-off">Turn off</button>' : '<button class="btn small" data-action="mail-bg-on">Turn on</button>'}</div>` : ''}
      <p class="muted" style="margin-top:8px">Google may ask you to confirm again about once an hour. That's normal.</p></div>
    <div class="card"><h3>${ic('cal')} Apple Calendar (iPhone, iPad, Mac)</h3>
      <p class="muted">Free. Your Hourglass events and schedule show up in Apple Calendar and update by themselves.</p>
      <div class="stack"><button class="btn" data-action="apple-sub">Subscribe on this device</button><button class="btn" data-action="apple-copy">Copy the calendar link</button></div>
      <details><summary>How to add it by hand</summary><p class="muted">On iPhone: Settings → Apps → Calendar → Calendar Accounts → Add Account → Other → Add Subscribed Calendar, then paste the link. Keep the link private: anyone with it can see your deadlines.</p></details></div>
    <div class="card"><h3>${ic('ai')} What the assistant remembers</h3>
      ${notes.length ? notes.map((n, i) => `<div class="logrow"><span>${esc(n)}</span><button class="btn small" data-action="note-del" data-i="${i}">Forget</button></div>`).join('') : '<p class="muted">Nothing yet. It saves short notes as it learns how you work.</p>'}
      <details style="margin-top:12px"><summary class="btn" style="display:inline-block;list-style:none;cursor:pointer">${ic('plus', 'sm')} New</summary>
        <form data-form="note" autocomplete="off" style="margin-top:10px">
          <label for="n-role">Role</label><input id="n-role" name="role" maxlength="40" placeholder="e.g. Teacher, Coach, Mom" required>
          <label for="n-name">Name</label><input id="n-name" name="name" maxlength="60" placeholder="e.g. Mr. Smith" required>
          <button class="primary">Save for the assistant</button></form></details></div>

    ${Care.settingsHTML().help}

    <p class="setgrp">Account</p>
    <div class="card"><h3>${ic('lock')} Change password</h3>
      <form data-form="password" autocomplete="off">
        <label for="s-cur">Current password</label><input id="s-cur" type="password" name="cur" autocomplete="current-password" required>
        <label for="s-new">New password (8+ characters)</label><input id="s-new" type="password" name="nw" autocomplete="new-password" required>
        <label for="s-new2">Confirm new password</label><input id="s-new2" type="password" name="nw2" autocomplete="new-password" required>
        <button class="primary">Change password</button></form></div>
    <div class="card"><h3>Research sharing</h3>
      <p>${p.consent ? (p.consentV >= 2 ? 'You agreed to share your logs and stress check-ins for research, under a random study code. Sharing stays on until you stop it.' : 'You agreed to share your logs for research, under a random study code.') : 'You are not sharing data for research.'}</p>
      <p class="muted">Your study code: <b>${esc(p.participantCode)}</b> (used instead of your name or User ID).${p.consent && status ? ` Last sync: ${esc(status)}.` : ''}</p>
      <div class="stack">${p.consent ? `${admin ? '<button class="btn" data-action="research-test">Test the spreadsheet connection</button>' : ''}<button class="btn" data-action="research-stop">Stop sharing</button>` : '<button class="btn" data-action="research-start">I agree to share my logs and check-ins for research</button>'}</div></div>
    <div class="card"><h3>Account</h3>
      <div class="stack"><button class="btn" data-action="logout">Log out</button><button class="btn" data-action="download-data">Download my data</button><button class="btn danger" data-action="delete-account">Delete my account and data</button></div></div>
    <div class="card"><h3>About</h3><p class="muted" style="margin:0"><a href="/privacy.html" target="_blank" rel="noopener">Privacy Policy</a> &nbsp;·&nbsp; <a href="/terms.html" target="_blank" rel="noopener">Terms of Service</a></p></div>`;
}

async function stopResearch() {
  if (!confirm('Stop sharing for research? This stops both your logs and your stress check-ins. What you already shared stays in the study, anonymously.')) return;
  lsDel(qKey());
  await patchProfile({ consent: false });
  toast('Sharing stopped. New logs and check-ins will stay private.');
  renderSettings();
}
async function startResearch() {
  const yes = await askConsent();
  if (!yes) return;
  await patchProfile({ consent: true, consentV: 2 });
  sendResearch({ action: 'consent' });
  Care.syncCheckins();
  state.logs.forEach(l => sendResearch({ action: 'upsert', category: l.category, date: l.date, hours: l.hours, rating: l.rating ?? null }));
  toast('Thank you. Sharing is on.');
  renderSettings();
}
// Deletes everything in the app. Rows already in the research spreadsheet are not touched.
async function downloadData() {
  const p = state.profile || {};
  const keep = ['userId', 'displayName', 'alerts', 'tz', 'checkins', 'goals', 'focus', 'consent', 'consentV', 'participantCode', 'nudge', 'weekly', 'todos', 'schedule', 'createdAt'];
  const profile = {}; for (const k of keep) if (p[k] !== undefined) profile[k] = p[k];
  let chats = [];
  try { chats = (await getDocs(collection(db, 'users', state.user.uid, 'ai'))).docs.filter(d => d.id !== 'memory').map(d => { const x = d.data(); let display = []; try { display = JSON.parse(x.display || '[]'); } catch {} return { title: x.title, folder: x.folder || null, messages: display }; }); } catch {}
  const data = {
    exportedAt: new Date().toISOString(), app: 'Hourglass', note: 'Your own data. Time-lapse recordings are stored only on your device and are not included.',
    profile, logs: state.logs.map(({ category, date, hours, rating }) => ({ category, date, hours, rating })),
    events: state.deadlines, todos: state.todos, schedule: state.schedule, aiChats: chats
  };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  a.download = `hourglass-my-data-${todayISO()}.json`; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast('Your data was downloaded ✓');
}
async function deleteAccount() {
  const pw = await askPassword('Delete your account?', 'This permanently deletes your logs, events, chats, reminders and account from Hourglass. It cannot be undone. Enter your password to continue.');
  if (!pw) return;
  const user = state.user;
  await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, pw));
  const uid = user.uid;
  const feedToken = state.profile?.calToken;
  stopListeners();
  lsDel(qKey());
  for (const name of ['logs', 'deadlines', 'ai']) {
    try {
      const snap = await getDocs(collection(db, 'users', uid, name));
      let batch = writeBatch(db), n = 0;
      for (const d of snap.docs) { batch.delete(d.ref); if (++n % 400 === 0) { await batch.commit(); batch = writeBatch(db); } }
      await batch.commit();
    } catch (e) { console.warn('delete', name, e); }
  }
  await Focus.clearRecs().catch(() => {});
  if (feedToken) await deleteDoc(doc(db, 'feeds', feedToken)).catch(() => {});
  await deleteDoc(doc(db, 'users', uid));
  try { const reg = await navigator.serviceWorker?.getRegistration(); const s = await reg?.pushManager.getSubscription(); await s?.unsubscribe(); } catch {}
  G.forgetAllTokens();
  await deleteUser(user);
  toast('Your account and app data were deleted.');
}

// ---------- actions (buttons) ----------
const actions = {
  authmode: b => setAuthMode(b.dataset.mode),
  goto: b => setTab(b.dataset.t),
  cat: b => { state.cat = b.dataset.c; renderLogTop(); renderLogForm(); renderLogList(); },
  day: b => { const i = $('#f-date'); i.value = addDays(todayISO(), +b.dataset.d); prefillLog(); },
  rate: b => { const f = b.closest('form'); setRating(f, +f.rating.value === +b.dataset.v ? 0 : +b.dataset.v); },
  range: b => { state.range[b.dataset.cat] = b.dataset.range; renderTrend(b.dataset.cat); },
  'del-log': async b => {
    const l = state.logs.find(x => x.id === b.dataset.id);
    if (!l || !confirm(`Delete the ${CATS[l.category].label.toLowerCase()} log for ${fmtDate(l.date)}?`)) return;
    await deleteLog(l);
    toast('Log deleted.');
  },
  'cal-prev': () => { state.calOpen = false; state.calMonth = new Date(state.calMonth.getFullYear(), state.calMonth.getMonth() - 1, 1); renderCalendar(); },
  'cal-next': () => { state.calOpen = false; state.calMonth = new Date(state.calMonth.getFullYear(), state.calMonth.getMonth() + 1, 1); renderCalendar(); },
  'cal-today': () => { state.calOpen = false; const n = new Date(); state.calMonth = new Date(n.getFullYear(), n.getMonth(), 1); state.calSel = todayISO(); renderCalendar(); },
  'cal-pick': b => { const same = state.calSel === b.dataset.date; state.calSel = b.dataset.date; state.calOpen = !(same && state.calOpen); const di = $('#d-date'); if (di && !state.editingEvent) di.value = state.calSel; renderCalendar(); },
  'edit-event': b => { state.editingEvent = b.dataset.id; ['#ev-rem'].forEach(q => $(q)?.remove()); renderCalendar(); $('#ev-form')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); },
  'edit-event-cancel': () => { state.editingEvent = null; const t = $('#d-title'), tm = $('#d-time'); if (t) t.value = ''; if (tm) tm.value = ''; $('#ev-rem')?.remove(); renderCalendar(); },
  'del-deadline': async b => {
    const d = state.deadlines.find(x => x.id === b.dataset.id);
    if (!d || !confirm(`Delete “${d.title}”?${copiesOf(d) ? ` It will also be removed from your ${copiesOf(d)}.` : ''}`)) return;
    toast(gcalNote(await removeDeadline(d), d));
    scheduleQueue();
  },
  chip: b => AI.ask(b.dataset.text),
  theme: async b => { applyTheme(b.dataset.t); await patchProfile({ theme: b.dataset.t }); renderSettings(); },
  ics: () => downloadReminderICS(state.alerts[0]?.time || DEFAULT_ALERT.time),
  'push-on': enablePush,
  'push-test': testPush,
  'alert-add': () => { readAlertForm(); state.alerts.push({ time: '07:00', label: '' }); renderSettings(); },
  'alert-del': async b => { readAlertForm(); state.alerts.splice(+b.dataset.i, 1); await saveAlerts(state.alerts); toast('Alert removed.'); },
  'close-modal': closeModal,
  'apple-sub': async () => { location.href = await calFeedUrl('webcal'); },
  'apple-copy': async () => {
    const url = await calFeedUrl('https');
    try { await navigator.clipboard.writeText(url); toast('Link copied. Keep it private.'); } catch { prompt('Copy this link:', url); }
  },
  'note-del': async b => { await AI.removeNote(+b.dataset.i); renderSettings(); },
  link: async b => {
    await G.getToken(b.dataset.svc);
    await patchProfile({ linked: { ...(state.profile.linked || {}), [b.dataset.svc]: true } });
    toast(`${SERVICES[b.dataset.svc].name} linked.`);
    if (b.dataset.svc === 'gmail') AI.startReplyWatch();
    renderSettings();
  },
  'mail-bg-on': async () => {
    if (!state.pushOn && !(state.profile.subs || []).length) throw new Error('Turn on alerts for this device first (above).');
    const code = await G.requestOfflineCode();
    const token = await state.user.getIdToken();
    const r = await fetch('/api/gmail-link', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ code }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Could not turn that on.');
    state.profile.gmailBg = true;
    toast('Email reply alerts are on ✓');
    renderSettings();
  },
  'mail-bg-off': async () => {
    const token = await state.user.getIdToken();
    const r = await fetch('/api/gmail-link', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ off: true }) });
    if (!r.ok) throw new Error('Could not turn that off. Try again.');
    state.profile.gmailBg = false;
    toast('Turned off.');
    renderSettings();
  },
  unlink: async b => {
    if (b.dataset.svc === 'gmail' && state.profile.gmailBg) { // also stop the background access
      try { const token = await state.user.getIdToken(); await fetch('/api/gmail-link', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ off: true }) }); state.profile.gmailBg = false; } catch {}
    }
    G.revoke(b.dataset.svc);
    await patchProfile({ linked: { ...(state.profile.linked || {}), [b.dataset.svc]: false } });
    renderSettings();
  },
  'research-test': async () => {
    if (!state.profile.consent) throw new Error('Turn on research sharing first.');
    if (!researchReady()) throw new Error('RESEARCH_URL is not set in config.js.');
    let result = null;
    for (const key of [STUDY_KEY, LEGACY_KEY]) {
      let j;
      try {
        const r = await fetch(RESEARCH_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, redirect: 'follow', body: JSON.stringify({ action: 'consent', code: state.profile.participantCode, key }) });
        j = await r.json();
      } catch { throw new Error('Could not reach the spreadsheet script. In Apps Script: Deploy → Manage deployments → "Who has access" must be Anyone.'); }
      if (j.ok) { result = { key, old: false }; break; }
      if (j.error === 'bad entry') { result = { key, old: true }; break; } // an old script: key accepted
      if (j.error !== 'bad key') throw new Error('The spreadsheet script answered: ' + j.error);
    }
    if (!result) throw new Error('The spreadsheet script rejected both keys. Its STUDY_KEY must be exactly the one in config.js.');
    const legacy = result.key === LEGACY_KEY || result.old;
    lsSet('hg_legacy', legacy ? '1' : '0');
    lsSet('hg_research_status', `ok${legacy ? ' (older sheet script)' : ''} ${new Date().toLocaleString()}`);
    localStorage.removeItem('hg_backfill_v2_' + state.user.uid);
    backfillResearch();
    toast(legacy ? 'Connected ✓ (the sheet is running an older script, but your logs will be saved)' : 'Connected ✓ The spreadsheet script is working.');
    renderSettings();
  },
  'research-stop': stopResearch,
  'research-start': startResearch,
  logout: () => { G.forgetAllTokens(); signOut(auth); },
  'delete-account': deleteAccount,
  ...Care.careActions,
  ...Focus.focusActions,
  'download-data': downloadData,
  ...AI.aiActions,
  ...Plan.planActions,
  ...Rem.actions
};
function readAlertForm() {
  const f = $('form[data-form="alerts"]');
  if (!f) return;
  state.alerts = state.alerts.map((a, i) => ({ time: f[`t${i}`]?.value || a.time, label: f[`l${i}`]?.value.trim() ?? a.label }));
}

document.addEventListener('click', async e => {
  const tab = e.target.closest('[data-tab]');
  if (tab) return setTab(tab.dataset.tab);
  const b = e.target.closest('[data-action]');
  if (!b || !actions[b.dataset.action]) return;
  try { await actions[b.dataset.action](b, e); } catch (err) { toast(err.message || 'Something went wrong.'); }
});

// ---------- forms ----------
const forms = {
  note: async f => {
    const role = f.role.value.trim(), name = f.name.value.trim();
    if (!role || !name) return toast('Type both a role and a name.');
    if (!(await AI.addNote(`${role}: ${name}`))) return toast('The assistant already remembers that.');
    toast('Saved ✓'); renderSettings();
  },
  auth: doAuth,
  log: async f => {
    const date = f.date.value;
    if (f.h.value === '' && f.m.value === '') return toast('Type the hours and/or minutes first.');
    const hours = Math.round(((+f.h.value || 0) + (+f.m.value || 0) / 60) * 100) / 100;
    if (!date || date > todayISO()) return toast('Pick a date that is today or earlier.');
    if (hours < 0 || hours > 24) return toast('Time must be between 0 and 24 hours.');
    const rating = f.rating && f.rating.value && !(state.cat === 'work' && hours === 0) ? +f.rating.value : null;
    await saveLog(state.cat, date, hours, rating);
    toast('Saved ✓');
    f.h.value = ''; f.m.value = ''; setRating(f, 0);
    prefillLog();
  },
  deadline: async f => {
    const title = f.title.value.trim();
    if (!title) return;
    let reminders = []; try { reminders = JSON.parse(f.reminders.value || '[]'); } catch {}
    if (state.editingEvent) { // saving changes to an event
      const d = state.deadlines.find(x => x.id === state.editingEvent);
      state.editingEvent = null;
      let msg = 'Changes saved ✓';
      if (d) { try { await updateEvent(d, { title, date: f.date.value, time: f.time.value, reminders, apple: f.apple ? f.apple.checked : undefined, repeat: f.repeat.value }); } catch (e) { msg = `Saved here, but Google Calendar failed: ${e.message}`; } }
      resetEventForm(); renderCalendar(); scheduleQueue(); toast(msg);
      return;
    }
    let msg = 'Event added ✓';
    try { await addDeadline({ title, date: f.date.value, time: f.time.value, gcal: !!f.gcal?.checked, reminders, apple: f.apple ? f.apple.checked : true, repeat: f.repeat.value }); }
    catch (e) { msg = `Saved here, but Google Calendar failed: ${e.message}`; }
    resetEventForm(); renderCalendar(); // empty form, reminders back to your defaults
    toast(msg);
  },
  name: async f => { await patchProfile({ displayName: f.name.value.trim() }); renderNav(); toast('Name saved.'); },
  alerts: async () => { readAlertForm(); await saveAlerts(state.alerts); toast(state.pushOn ? 'Alerts saved.' : 'Alerts saved. Turn on alerts for this device to get them.'); },
  password: async f => {
    if (f.nw.value.length < 8) return toast('New password must be at least 8 characters.');
    if (f.nw.value !== f.nw2.value) return toast('The new passwords do not match.');
    try {
      await reauthenticateWithCredential(state.user, EmailAuthProvider.credential(state.user.email, f.cur.value));
      await updatePassword(state.user, f.nw.value);
      f.reset();
      toast('Password changed.');
    } catch (e) { toast(e.code === 'auth/invalid-credential' || e.code === 'auth/wrong-password' ? 'Your current password is wrong.' : 'Could not change the password.'); }
  },
  ...Care.careForms,
  ...Focus.focusForms,
  todo: f => Plan.planForms.todo(f),
  todoedit: f => Plan.planForms.todoedit(f),
  block: f => Plan.planForms.block(f),
  ai: async f => { const t = f.q.value.trim(); if (!t && !AI.hasAttachments()) return; f.q.value = ''; f.q.style.height = ''; await AI.ask(t, AI.takeAttachments()); }
};
document.addEventListener('submit', async e => {
  const f = e.target.closest('form[data-form]');
  if (!f) return;
  e.preventDefault();
  try { await forms[f.dataset.form](f); } catch (err) { toast(err.message || 'Something went wrong.'); }
});
document.addEventListener('change', e => { if (e.target.id === 'f-date') prefillLog(); });
// Chat box: Enter sends, Shift+Enter makes a new line; the box grows as you type.
document.addEventListener('keydown', e => {
  if (e.target.matches('#tab-ai textarea[name=q]') && e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); e.target.form.requestSubmit(); }
});
document.addEventListener('input', e => { if (e.target.matches('#log-form input[name=h], #log-form input[name=m]')) syncRatingLock(e.target.form); });
document.addEventListener('input', e => {
  if (e.target.matches('#tab-ai textarea[name=q]')) { e.target.style.height = 'auto'; e.target.style.height = Math.min(e.target.scrollHeight, 150) + 'px'; }
});
navigator.serviceWorker?.addEventListener('message', ev => { if (ev.data?.hgOpen === 'week' && state.profile) setTab('week'); });
window.addEventListener('online', () => { if (state.user) { flushQueue(); Care.syncCheckins(); } });

// Switching an event between "with a time" and "all day" swaps the reminder choices.
document.addEventListener('input', e => {
  if (e.target.id !== 'd-time') return;
  const box = $('#ev-rem'); if (!box) return;
  const kind = e.target.value ? 'event' : 'allday';
  if (box.dataset.kind !== kind) Rem.setPicker(box, Rem.defaultsFor(state.profile, kind), kind);
});
// Settings: the reminders new events and schedule blocks start with.
document.addEventListener('remchange', e => {
  const { id, list } = e.detail || {};
  if (!id || !id.startsWith('def-') || !state.profile) return;
  patchProfile({ defaults: { ...(state.profile.defaults || {}), [id.slice(4)]: list } }).then(() => toast('Default saved ✓')).catch(() => toast("Couldn't save that."));
});
