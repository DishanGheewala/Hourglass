// Focus sessions (timer + optional time-lapse), the Recordings library, and Goals (sleep, study, wake-up time).
// Time-lapse videos are made on the device and stored in the browser (IndexedDB). They are NEVER uploaded.
import { esc, todayISO, addDays, fmtHM, fmtDate, fmtTime12, pad } from './util.js';

let C = null; // { state, $, ic, toast, openModal, closeModal, patchProfile, saveLog, addAlert, uid }
export const initFocus = ctx => { C = ctx; };

const INTERVAL_MS = 5000;   // one time-lapse frame every 5 seconds
const MAX_FRAMES = 900;     // beyond this, every other frame is dropped and the gap doubles (keeps memory small)
const FPS = 24;
const uid = () => C.state.user?.uid || '';
const runKey = () => 'hg_focus_run_' + uid();

// ---------- tiny IndexedDB store for recordings (on this device only) ----------
let dbp = null;
const idb = () => dbp || (dbp = new Promise((res, rej) => {
  const r = indexedDB.open('hourglass-focus', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('rec', { keyPath: 'id' });
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
}));
const tx = async (mode, fn) => { const d = await idb(); return new Promise((res, rej) => { const t = d.transaction('rec', mode); const out = fn(t.objectStore('rec')); t.oncomplete = () => res(out.result); t.onerror = () => rej(t.error); }); };
export const recList = async () => ((await tx('readonly', s => s.getAll())) || []).filter(r => r.uid === uid()).sort((a, b) => b.created - a.created);
const recPut = r => tx('readwrite', s => s.put(r));
const recDel = id => tx('readwrite', s => s.delete(id));
export const clearRecs = async () => { for (const r of await recList()) await recDel(r.id); };

// ---------- running session ----------
let run = null;      // { start, left, rec, frames, gap, stream, video, canvas, timers, wake }
let busy = false;    // encoding the video
let urls = [];       // object URLs of the recordings page
export const running = () => !!run;

const sessions = () => (C.state.profile?.focus || []);
const fmtClock = s => { const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return `${h ? h + ':' + pad(m) : m}:${pad(Math.floor(s % 60))}`; };
const fmtDur = s => (s < 60 ? `${Math.round(s)}s` : fmtHM(Math.round(s / 36) / 100));
const elapsed = () => run ? Math.max(0, Math.floor((Date.now() - run.start) / 1000)) : 0;

async function lockScreen() {
  try { if (run && !run.wake && navigator.wakeLock && !document.hidden) run.wake = await navigator.wakeLock.request('screen'); } catch {}
}
function onVis() {
  if (!run) return;
  if (document.hidden) { run.left++; run.wake = null; saveRun(); } else lockScreen();
  if (C.state.tab === 'focus') paintFocus();
}
const saveRun = () => { try { localStorage.setItem(runKey(), JSON.stringify({ start: run.start, left: run.left, rec: false })); } catch {} };

async function grabFrame() {
  if (!run?.video || !run.video.videoWidth) return;
  const c = run.canvas, w = 480, h = Math.round(w * run.video.videoHeight / run.video.videoWidth);
  c.width = w; c.height = h;
  c.getContext('2d').drawImage(run.video, 0, 0, w, h);
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.6));
  if (!blob || !run) return;
  run.frames.push({ blob, t: Math.round((Date.now() - run.start) / 1000) });
  if (run.frames.length >= MAX_FRAMES) { run.frames = run.frames.filter((_, i) => i % 2 === 0); run.gap *= 2; clearInterval(run.camTimer); run.camTimer = setInterval(grabFrame, run.gap); }
}

export async function startSession(withCamera) {
  if (run || busy) return;
  run = { start: Date.now(), left: 0, rec: false, frames: [], gap: INTERVAL_MS, stream: null, video: null, canvas: document.createElement('canvas'), wake: null };
  if (withCamera) {
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new Error('unsupported');
      run.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 } }, audio: false });
      const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.srcObject = run.stream;
      await v.play(); run.video = v; run.rec = true;
      await new Promise(r => setTimeout(r, 400));
      await grabFrame();
      run.camTimer = setInterval(grabFrame, run.gap);
    } catch (e) {
      C.toast(e.message === 'unsupported' ? 'This browser cannot record a time-lapse, so only the timer is running.' : 'Camera not allowed, so only the timer is running.');
      run.stream?.getTracks().forEach(t => t.stop()); run.stream = null; run.video = null; run.rec = false;
    }
  }
  run.start = Date.now();
  run.tick = setInterval(() => { const el = document.getElementById('fc-time'); if (el) el.textContent = fmtClock(elapsed()); }, 1000);
  document.addEventListener('visibilitychange', onVis);
  saveRun(); lockScreen(); paintFocus();
}

function pickMime() {
  return ['video/mp4;codecs=avc1', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find(m => MediaRecorder.isTypeSupported?.(m)) || '';
}
async function encode(frames, onProgress) {
  const first = await createImageBitmap(frames[0].blob);
  const c = document.createElement('canvas'); c.width = first.width; c.height = first.height;
  const g = c.getContext('2d');
  const mime = pickMime();
  const stream = c.captureStream(FPS);
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 900000 } : undefined);
  const chunks = []; rec.ondataavailable = e => e.data.size && chunks.push(e.data);
  const done = new Promise(r => { rec.onstop = r; });
  rec.start(500);
  for (let i = 0; i < frames.length; i++) {
    const bmp = await createImageBitmap(frames[i].blob);
    g.drawImage(bmp, 0, 0);
    g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(8, c.height - 34, 108, 26);
    g.fillStyle = '#fff'; g.font = '600 16px sans-serif'; g.fillText(fmtClock(frames[i].t), 16, c.height - 15);
    bmp.close?.();
    await new Promise(r => setTimeout(r, 1000 / FPS));
    onProgress?.(i + 1, frames.length);
  }
  await new Promise(r => setTimeout(r, 120));
  rec.stop(); await done; stream.getTracks().forEach(t => t.stop());
  return new Blob(chunks, { type: (rec.mimeType || mime || 'video/webm').split(';')[0] });
}

export async function stopSession() {
  if (!run) return;
  const r = run; run = null;
  clearInterval(r.tick); clearInterval(r.camTimer);
  document.removeEventListener('visibilitychange', onVis);
  r.stream?.getTracks().forEach(t => t.stop());
  try { r.wake?.release?.(); } catch {}
  try { localStorage.removeItem(runKey()); } catch {}
  const secs = Math.max(0, Math.round((Date.now() - r.start) / 1000));
  const date = todayISOOf(r.start);
  if (secs < 60) { C.toast('Under a minute, so it was not logged.'); return paintFocus(); }
  let recId = null;
  if (r.rec && r.frames.length >= 2) {
    busy = { i: 0, n: r.frames.length }; paintFocus();
    try {
      const blob = await encode(r.frames, (i, n) => { busy = { i, n }; const el = document.getElementById('fc-prog'); if (el) el.textContent = `Making your time-lapse… ${Math.round(100 * i / n)}%`; });
      recId = 'r' + r.start;
      await recPut({ id: recId, uid: uid(), date, secs, created: r.start, mime: blob.type, size: blob.size, blob });
    } catch (e) { console.warn('time-lapse failed', e); C.toast('Your study time was saved, but the time-lapse could not be made.'); }
    busy = false;
  }
  // add the time to today's Study / Work log (several sessions add up)
  const ex = C.state.logs.find(l => l.id === `work_${date}`);
  const hours = Math.min(24, Math.round(((ex?.hours || 0) + secs / 3600) * 100) / 100);
  await C.saveLog('work', date, hours, ex?.rating ?? null);
  const list = [...sessions(), { id: 's' + r.start, date, secs, left: r.left, rec: recId }].slice(-150);
  await C.patchProfile({ focus: list });
  C.toast(`Saved ✓ ${fmtDur(secs)} added to Study / Work`);
  paintFocus();
}
const todayISOOf = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

export function discardSession() {
  if (!run) return;
  const r = run; run = null;
  clearInterval(r.tick); clearInterval(r.camTimer);
  document.removeEventListener('visibilitychange', onVis);
  r.stream?.getTracks().forEach(t => t.stop());
  try { r.wake?.release?.(); } catch {}
  try { localStorage.removeItem(runKey()); } catch {}
  paintFocus();
}

// ---------- Focus tab ----------
export function renderFocus() { paintFocus(); }
function paintFocus() {
  const el = C.$('#tab-focus'); if (!el || C.state.tab !== 'focus') return;
  const today = todayISO();
  const todays = sessions().filter(s => s.date === today);
  const tot = todays.reduce((a, s) => a + s.secs, 0);
  const sum = todays.length ? `${todays.length} session${todays.length === 1 ? '' : 's'} today, ${fmtDur(tot)} in total` : 'No focus sessions yet today.';
  let main;
  if (busy) main = `<div class="card focus-card"><p class="eyebrow">Almost done</p><div class="focus-time" style="font-size:28px" id="fc-prog">Making your time-lapse… ${Math.round(100 * busy.i / busy.n)}%</div><p class="muted">Keep this page open for a moment.</p></div>`;
  else if (run) main = `<div class="card focus-card on">
      <p class="eyebrow">${run.rec ? 'Recording a time-lapse' : 'Focusing'}</p>
      <div class="focus-time" id="fc-time">${fmtClock(elapsed())}</div>
      <p class="muted">${run.left ? `You left the app ${run.left} time${run.left === 1 ? '' : 's'}.` : 'You have stayed in the app. Nice focus!'}</p>
      <p class="muted small">Hourglass alerts are muted while you focus.</p>
      <div class="stack"><button class="primary" data-action="focus-stop">Stop and save</button><button class="btn" data-action="focus-discard">Discard</button></div></div>`;
  else main = `<div class="card focus-card">
      <div class="focus-time">0:00</div>
      <p class="muted">${esc(sum)}</p>
      <label class="check"><input type="checkbox" id="fc-cam"> Record a time-lapse of me studying</label>
      <p class="muted small">The camera takes a picture every few seconds and makes a short sped-up video. It stays on <b>this device</b> and is never uploaded. Prop your phone or laptop up so it can see you.</p>
      <button class="primary" data-action="focus-start">Start focusing</button></div>`;
  const hist = sessions().slice(-6).reverse().map(s => `<li><span>${esc(fmtDate(s.date))}</span><b>${fmtDur(s.secs)}</b><button class="btn small danger" data-action="sess-del" data-id="${esc(s.id)}">Delete</button><small>${s.left ? `left the app ${s.left}×` : 'stayed focused'}${s.rec ? ' · time-lapse saved' : ''}</small></li>`).join('');
  el.innerHTML = `
    <div class="pagehead" data-cat="work"><span class="ico">${C.ic('timer')}</span><div><h2>Focus</h2><p>Time yourself. It is added to Study / Work for you.</p></div></div>
    ${main}
    ${hist ? `<div class="card"><h3>Recent sessions</h3><ul class="sess">${hist}</ul></div>` : ''}
    <div class="card"><details><summary><b>Block distractions on your phone (free)</b></summary>
      <p class="muted">A website cannot block other apps, but your phone can. Set it up once:</p>
      <p><b>iPhone:</b> Settings → Focus → + → Work or Study. Choose which apps and people can notify you, then turn it on when you start a session.</p>
      <p><b>Android:</b> Settings → Digital Wellbeing → Focus mode. Pick the apps to pause, then tap Turn on now.</p>
      <p class="muted small">Tip: also try Screen Time (iPhone) or Digital Wellbeing (Android) to see how much time you spend on your phone each day.</p></details></div>`;
}

// ---------- Recordings tab ----------
export async function renderRecs() {
  const el = C.$('#tab-recs'); if (!el) return;
  urls.forEach(u => URL.revokeObjectURL(u)); urls = [];
  let list = [];
  try { list = await recList(); } catch { list = []; }
  const total = list.reduce((a, r) => a + (r.size || 0), 0);
  const cards = list.map(r => {
    const u = URL.createObjectURL(r.blob); urls.push(u);
    return `<div class="card rec"><video src="${u}" controls playsinline preload="metadata"></video>
      <div class="rec-info"><div><b>${esc(fmtDate(r.date))}</b><small>${fmtDur(r.secs)} studied · ${(r.size / 1048576).toFixed(1)} MB</small></div>
      <div class="rec-btns"><a class="btn small" href="${u}" download="hourglass-${r.date}.${r.mime.includes('mp4') ? 'mp4' : 'webm'}">Download</a><button class="btn small danger" data-action="rec-del" data-id="${esc(r.id)}">Delete</button></div></div></div>`;
  }).join('');
  el.innerHTML = `
    <div class="pagehead" data-cat="schedule"><span class="ico">${C.ic('film')}</span><div><h2>Recordings</h2><p>Your study time-lapses</p></div></div>
    <div class="card"><p class="muted" style="margin:0">These videos are saved <b>only on this device</b> and are never uploaded. If you clear your browser data or switch devices, they are gone, so download any you want to keep.${list.length ? ` Using ${(total / 1048576).toFixed(1)} MB.` : ''}</p></div>
    ${list.length > 1 ? '<button class="btn danger" data-action="rec-delall">Delete all recordings</button>' : ''}
    ${cards || '<div class="card"><p class="muted" style="margin:0">No recordings yet. Start a focus session with the time-lapse option on the Focus tab.</p></div>'}`;
}

// ---------- Goals tab ----------
export const goals = () => ({ sleep: 8.5, study: 2, wake: '06:30', ...(C.state.profile?.goals || {}) });
export function bedtime(g) {
  const [h, m] = g.wake.split(':').map(Number);
  let t = h * 60 + m - Math.round(g.sleep * 60) - 15; // 15 min to fall asleep
  t = ((t % 1440) + 1440) % 1440;
  return `${pad(Math.floor(t / 60))}:${pad(t % 60)}`;
}
function weekHits(cat, goal) {
  const today = todayISO(), from = addDays(today, -6);
  const pts = C.state.logs.filter(l => l.category === cat && l.date >= from && l.date <= today);
  return { logged: pts.length, hit: pts.filter(l => l.hours >= goal).length };
}
export function renderGoals() {
  const el = C.$('#tab-goals'); if (!el) return;
  const g = goals(), bed = bedtime(g);
  const s = weekHits('sleep', g.sleep), w = weekHits('work', g.study);
  const alertOn = (C.state.alerts || []).some(a => /^Wind down/.test(a.label || ''));
  const wd = (() => { const [h, m] = bed.split(':').map(Number); const t = ((h * 60 + m - 30) % 1440 + 1440) % 1440; return `${pad(Math.floor(t / 60))}:${pad(t % 60)}`; })();
  const bar = (n, of) => `<div class="gbar"><i style="width:${of ? Math.round(100 * n / of) : 0}%"></i></div>`;
  el.innerHTML = `
    <div class="pagehead" data-cat="sleep"><span class="ico">${C.ic('target')}</span><div><h2>Goals</h2><p>Set a target and see how the week is going</p></div></div>
    <div class="card"><h3>Your bedtime</h3>
      <div class="bedtime">${esc(fmtTime12(bed))}</div>
      <p class="muted">To wake up at <b>${esc(fmtTime12(g.wake))}</b> and sleep <b>${fmtHM(g.sleep)}</b>, aim to be in bed by this time (this includes about 15 minutes to fall asleep).</p>
      <button class="btn" data-action="goal-windown" data-time="${wd}">${alertOn ? 'Update' : 'Add'} my wind-down alert (${esc(fmtTime12(wd))})</button>
      ${alertOn ? '<button class="btn" data-action="goal-windown-off">Turn it off</button>' : ''}</div>
    <div class="card"><h3>My goals</h3>
      <form data-form="goals">
        <label for="g-wake">I plan to wake up at</label><input id="g-wake" type="time" name="wake" value="${esc(g.wake)}" required>
        <label for="g-sleep">Sleep goal (hours per night)</label><input id="g-sleep" type="number" name="sleep" min="4" max="12" step="0.25" value="${g.sleep}" required>
        <label for="g-study">Study / Work goal (hours per day)</label><input id="g-study" type="number" name="study" min="0" max="16" step="0.25" value="${g.study}" required>
        <button class="primary">Save my goals</button></form>
      <p class="muted small">Most teens do best with 8 to 10 hours of sleep.</p></div>
    <div class="card"><h3>The last 7 days</h3>
      <p><b>${s.hit} of 7</b> nights on your sleep goal${s.logged < 7 ? ` <span class="muted">(${s.logged} logged)</span>` : ''}</p>${bar(s.hit, 7)}
      <p style="margin-top:14px"><b>${w.hit} of 7</b> days on your study goal${w.logged < 7 ? ` <span class="muted">(${w.logged} logged)</span>` : ''}</p>${bar(w.hit, 7)}</div>`;
}

// ---------- actions and forms ----------
export const focusActions = {
  'focus-start': () => startSession(!!document.getElementById('fc-cam')?.checked),
  'focus-stop': () => stopSession(),
  'focus-discard': () => C.openModal(`<h3>Discard this session?</h3><p class="muted">The time will not be added to Study / Work.</p><div class="stack"><button class="btn danger" data-action="focus-discard-yes">Discard</button><button class="btn" data-action="close-modal">Keep going</button></div>`),
  'focus-discard-yes': () => { C.closeModal(); discardSession(); },
  'rec-del': b => C.openModal(`<h3>Delete this recording?</h3><p class="muted">The video is removed from this device. Your logged study time stays.</p><div class="stack"><button class="btn danger" data-action="rec-del-yes" data-id="${esc(b.dataset.id)}">Delete</button><button class="btn" data-action="close-modal">Cancel</button></div>`),
  'rec-delall': () => C.openModal(`<h3>Delete all recordings?</h3><p class="muted">Every time-lapse is removed from this device. Your logged study time stays.</p><div class="stack"><button class="btn danger" data-action="rec-delall-yes">Delete all</button><button class="btn" data-action="close-modal">Cancel</button></div>`),
  'rec-delall-yes': async () => { C.closeModal(); await clearRecs(); renderRecs(); C.toast('All recordings deleted'); },
  'sess-del': b => C.openModal(`<h3>Delete this session?</h3><p class="muted">It is removed from this list, along with its time-lapse if it has one. The time already added to Study / Work stays (change it on the Study tab).</p><div class="stack"><button class="btn danger" data-action="sess-del-yes" data-id="${esc(b.dataset.id)}">Delete</button><button class="btn" data-action="close-modal">Cancel</button></div>`),
  'sess-del-yes': async b => {
    C.closeModal();
    const s = sessions().find(x => x.id === b.dataset.id);
    if (s?.rec) await recDel(s.rec).catch(() => {});
    await C.patchProfile({ focus: sessions().filter(x => x.id !== b.dataset.id) });
    paintFocus();
  },
  'rec-del-yes': async b => { C.closeModal(); await recDel(b.dataset.id); renderRecs(); },
  'goal-windown': async b => {
    const list = (C.state.alerts || []).filter(a => !/^Wind down/.test(a.label || ''));
    await C.addAlert([...list, { time: b.dataset.time, label: `Wind down: bedtime is at ${fmtTime12(bedtime(goals()))}` }]);
    C.toast('Alert added ✓'); renderGoals();
  },
  'goal-windown-off': async () => { await C.addAlert((C.state.alerts || []).filter(a => !/^Wind down/.test(a.label || ''))); renderGoals(); }
};
export const focusForms = {
  goals: async f => {
    const g = { wake: f.wake.value, sleep: +f.sleep.value, study: +f.study.value };
    if (!/^\d{2}:\d{2}$/.test(g.wake) || !(g.sleep >= 4 && g.sleep <= 12) || !(g.study >= 0 && g.study <= 16)) return C.toast('Check your goals: sleep 4 to 12 hours, study 0 to 16 hours.');
    await C.patchProfile({ goals: g });
    // keep an existing wind-down alert in step with the new bedtime
    if ((C.state.alerts || []).some(a => /^Wind down/.test(a.label || ''))) {
      const [h, m] = bedtime(g).split(':').map(Number), t = ((h * 60 + m - 30) % 1440 + 1440) % 1440;
      await C.addAlert([...C.state.alerts.filter(a => !/^Wind down/.test(a.label || '')), { time: `${pad(Math.floor(t / 60))}:${pad(t % 60)}`, label: `Wind down: bedtime is at ${fmtTime12(bedtime(g))}` }]);
    }
    C.toast('Goals saved ✓'); renderGoals();
  }
};

// If the page was reloaded during a session, tell the student (the camera cannot resume).
export function resumeNote() {
  try {
    const r = JSON.parse(localStorage.getItem(runKey()) || 'null');
    if (!r || run) return;
    localStorage.removeItem(runKey());
    const secs = Math.round((Date.now() - r.start) / 1000);
    if (secs >= 60 && secs < 6 * 3600) {
      run = { start: r.start, left: r.left || 0, rec: false, frames: [], gap: INTERVAL_MS, canvas: document.createElement('canvas') };
      run.tick = setInterval(() => { const el = document.getElementById('fc-time'); if (el) el.textContent = fmtClock(elapsed()); }, 1000);
      document.addEventListener('visibilitychange', onVis);
      C.toast('Your focus session is still running (the camera stopped when the page reloaded).');
    }
  } catch {}
}
