// Reminders for events and schedule blocks: the choices, the picker, and the queue of upcoming push alerts.
import { esc, fmtTime12, toISO, occursOn, addDays, REPEATS } from './util.js';

// [minutes before the start, label]. Negative means after midnight on the day (all-day events).
export const TIMED = [[0, 'At the time of the event'], [5, '5 minutes before'], [10, '10 minutes before'], [15, '15 minutes before'], [30, '30 minutes before'], [60, '1 hour before'], [120, '2 hours before'], [1440, '1 day before'], [2880, '2 days before'], [10080, '1 week before']];
export const ALLDAY = [[-540, 'On the day, 9:00 AM'], [900, 'The day before, 9:00 AM'], [2340, '2 days before, 9:00 AM'], [9540, '1 week before, 9:00 AM']];
export const BLOCK = TIMED.slice(0, 8).map(([m, l]) => [m, m === 0 ? 'When it starts' : l]);
export const DEFAULTS = { event: [30], allday: [900], block: [10] };
export const optionsFor = kind => (kind === 'allday' ? ALLDAY : kind === 'block' ? BLOCK : TIMED);
// All-day events start at midnight, so "N days before at 9:00 AM" is N*1440 - 540 minutes before, and "on the day at 3:30 PM" is -(15*60+30).
const hhmm = t => `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
export function allDayLabel(m) {
  if (m <= 0) return `On the day, ${fmtTime12(hhmm(-m))}`;
  const days = Math.ceil(m / 1440);
  return `${days === 1 ? 'The day before' : days + ' days before'}, ${fmtTime12(hhmm(days * 1440 - m))}`;
}
export const customMinutes = (days, time) => { const [h, mi] = String(time || '09:00').split(':').map(Number); const t = (h || 0) * 60 + (mi || 0); return days * 1440 - t; };
export const label = (m, kind) => (optionsFor(kind).find(o => o[0] === m) || ALLDAY.find(o => o[0] === m) || (kind === 'allday' ? [m, allDayLabel(m)] : TIMED.find(o => o[0] === m)) || [m, `${m} minutes before`])[1];

// Keeps whole numbers in a sensible range, no repeats, smallest first. With a kind, drops choices that kind doesn't offer.
export function norm(list, kind) {
  let out = [...new Set((Array.isArray(list) ? list : []).map(Number).filter(m => Number.isInteger(m) && m >= -1439 && m <= 40320))];
  if (kind && kind !== 'allday') out = out.filter(m => optionsFor(kind).some(o => o[0] === m)); // all-day reminders can be any time you choose
  return out.sort((a, b) => a - b).slice(0, 5);
}
export const defaultsFor = (profile, kind) => { const d = profile?.defaults?.[kind]; return Array.isArray(d) ? norm(d, kind) : [...DEFAULTS[kind]]; };

// ---------- picker (a row of chips plus an "add" menu) ----------
export function pickerHTML(id, selected, kind) {
  const sel = norm(selected, kind);
  const left = optionsFor(kind).filter(o => !sel.includes(o[0]));
  return `<div class="rempick" id="${esc(id)}" data-kind="${esc(kind)}"><input type="hidden" name="reminders" value="${esc(JSON.stringify(sel))}">
    <div class="remchips">${sel.length ? sel.map(m => `<span class="remchip">🔔 ${esc(label(m, kind))}<button type="button" data-action="rem-del" data-m="${m}" aria-label="Remove reminder: ${esc(label(m, kind))}">×</button></span>`).join('') : '<span class="muted">No reminders</span>'}</div>
    ${sel.length < 5 && (left.length || kind === 'allday') ? `<select class="rem-add" aria-label="Add a reminder"><option value="">+ Add a reminder…</option>${left.map(([m, l]) => `<option value="${m}">${esc(l)}</option>`).join('')}${kind === 'allday' ? '<option value="custom">Choose your own time…</option>' : ''}</select>` : ''}
    ${kind === 'allday' ? `<div class="rem-custom" hidden><div class="row"><div><label>When</label><select class="rc-days" aria-label="Which day">${[0, 1, 2, 3, 4, 5, 6, 7, 10, 14, 21, 28].map(n => `<option value="${n}">${n === 0 ? 'On the day' : n === 1 ? '1 day before' : n + ' days before'}</option>`).join('')}</select></div>
      <div><label>At</label><input class="rc-time" type="time" value="09:00" aria-label="Time of day"></div></div>
      <div class="row" style="margin-top:8px;align-items:stretch"><button type="button" class="btn" data-action="rem-custom-add">Add this reminder</button><button type="button" class="btn" data-action="rem-custom-cancel">Cancel</button></div></div>` : ''}</div>`;
}
export const read = box => { try { return JSON.parse(box.querySelector('input[name=reminders]').value || '[]'); } catch { return []; } };
export function setPicker(box, list, kind) {
  const id = box.id, k = kind || box.dataset.kind;
  box.outerHTML = pickerHTML(id, list, k);
  const nb = document.getElementById(id);
  nb?.dispatchEvent(new CustomEvent('remchange', { bubbles: true, detail: { id, kind: k, list: norm(list, k) } }));
}
export const actions = {
  'rem-del': b => { const box = b.closest('.rempick'); setPicker(box, read(box).filter(m => m !== +b.dataset.m)); },
  'rem-custom-add': b => {
    const box = b.closest('.rempick'); const c = box.querySelector('.rem-custom');
    const m = customMinutes(+c.querySelector('.rc-days').value, c.querySelector('.rc-time').value || '09:00');
    setPicker(box, [...read(box), m]);
  },
  'rem-custom-cancel': b => { b.closest('.rem-custom').hidden = true; }
};
export function initReminders() {
  document.addEventListener('change', e => {
    if (!e.target.matches?.('.rem-add') || e.target.value === '') return;
    const box = e.target.closest('.rempick');
    if (e.target.value === 'custom') { e.target.value = ''; box.querySelector('.rem-custom').hidden = false; return; }
    setPicker(box, [...read(box), +e.target.value]);
  });
}

// ---------- text for the notification ----------
const dur = m => (m < 60 ? `${m} minute${m === 1 ? '' : 's'}` : m < 1440 ? `${m / 60} hour${m === 60 ? '' : 's'}` : m < 10080 ? `${Math.round(m / 1440)} day${m < 2880 ? '' : 's'}` : `${Math.round(m / 10080)} week${m < 20160 ? '' : 's'}`);
export function startText(title, m, time) {
  if (!time) { const n = m <= 0 ? 0 : Math.ceil(m / 1440); return n <= 0 ? `Today: ${title}` : n === 1 ? `Tomorrow: ${title}` : n === 7 ? `In 1 week: ${title}` : `In ${n} days: ${title}`; }
  return m === 0 ? `${title} starts now` : `${title} starts in ${dur(m)} (${fmtTime12(time)})`;
}

// ---------- the queue of upcoming push reminders ----------
// The browser works out exactly when each reminder should fire (in the student's own time zone) and saves a short list on
// their profile. The server only has to send whatever is due. Done by the app whenever events or the schedule change.
const HORIZON_DAYS = 21;
const ymd = d => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
export function buildQueue({ events = [], schedule = [], now = Date.now() }) {
  const out = [], limit = now + HORIZON_DAYS * 86400000;
  for (const e of events) {
    const rem = norm(e.reminders);
    if (!rem.length || !/^\d{4}-\d{2}-\d{2}$/.test(e.date || '')) continue;
    const timed = /^\d{2}:\d{2}$/.test(e.time || '');
    const [Y, M, D] = e.date.split('-').map(Number), [h, mi] = timed ? e.time.split(':').map(Number) : [0, 0];
    // a repeating event: every date it falls on from yesterday to a bit past the horizon (reminders can be up to 4 weeks early)
    const dates = [];
    if (REPEATS[e.repeat]) { const t0 = toISO(new Date(now)); for (let i = -1; i <= HORIZON_DAYS + 29; i++) { const iso = addDays(t0, i); if (occursOn(e, iso)) dates.push(iso); } }
    else dates.push(e.date);
    for (const iso of dates) {
      const [y, mo, da] = iso.split('-').map(Number);
      const start = new Date(y, mo - 1, da, h, mi).getTime();
      for (const m of rem) { const at = start - m * 60000; if (at > now && at <= limit) out.push({ at, key: `e:${e.id}:${m}${REPEATS[e.repeat] ? ':' + iso.replace(/-/g, '') : ''}`, text: startText(e.title, m, timed ? e.time : '') }); }
    }
  }
  for (const b of schedule) {
    const rem = norm(b.reminders);
    if (!rem.length || !Array.isArray(b.days) || !/^\d{2}:\d{2}$/.test(b.start || '')) continue;
    const [h, mi] = b.start.split(':').map(Number);
    for (let i = 0; i <= HORIZON_DAYS; i++) {
      const d = new Date(now); d.setDate(d.getDate() + i);
      if (!b.days.includes(d.getDay())) continue;
      const start = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, mi).getTime();
      for (const m of rem) { const at = start - m * 60000; if (at > now && at <= limit) out.push({ at, key: `s:${b.id}:${m}:${ymd(d)}`, text: startText(b.title, m, b.start) }); }
    }
  }
  return out.sort((a, b) => a.at - b.at).slice(0, 120);
}
export const summary = (list, kind) => norm(list).map(m => label(m, kind)).join(', ');
