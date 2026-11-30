// To-do list and weekly schedule. Both are saved on the student's own profile document, so they need no extra database setup.
import { esc, todayISO, toISO, fmtDate, fmtTime12 } from './util.js';
import * as G from './google.js';
import * as Rem from './reminders.js';

let D; // dependencies from app.js: { state, patchProfile, toast, onScheduleChange }
export function initPlan(deps) { D = deps; }
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const ic = (n, cls = '') => `<svg class="i ${cls}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

async function commit(key) {
  try { await D.patchProfile({ [key]: D.state[key] }); }
  catch (e) { console.warn('save failed', key, e); D.toast("Couldn't save that. Check your connection and try again."); }
}

// ================= To-do list =================
let editingTodo = null;
const rank = p => (p === 'high' ? 0 : 1);
const byUrgency = (a, b) => (a.due || '9999').localeCompare(b.due || '9999') || rank(a.pri) - rank(b.pri) || (a.createdAt || 0) - (b.createdAt || 0);

function todoBadges(t) {
  const today = todayISO();
  const out = [];
  if (t.pri === 'high') out.push('<span class="badge2 hi">★ High</span>');
  if (t.due) {
    if (!t.done && t.due < today) out.push(`<span class="badge2 late">Overdue · ${esc(fmtDate(t.due))}</span>`);
    else if (t.due === today) out.push('<span class="badge2 today">Today</span>');
    else out.push(`<span class="badge2">${esc(fmtDate(t.due))}</span>`);
  }
  return out.join('');
}
function todoRow(t) {
  if (editingTodo === t.id) {
    return `<form class="todo" data-form="todoedit" data-id="${esc(t.id)}"><div class="tbody"><input name="text" value="${esc(t.text)}" maxlength="200" aria-label="Edit task" required></div>
      <button class="btn small" aria-label="Save">${ic('check', 'sm')}</button><button type="button" class="btn small" data-action="todo-edit-cancel">Cancel</button></form>`;
  }
  return `<div class="todo ${t.done ? 'done' : ''}"><input type="checkbox" class="tick" data-action="todo-toggle" data-id="${esc(t.id)}" ${t.done ? 'checked' : ''} aria-label="Done: ${esc(t.text)}">
    <div class="tbody"><span class="ttext">${esc(t.text)}</span><div>${todoBadges(t)}</div></div>
    ${t.done ? '' : `<button class="icon-btn" data-action="todo-edit" data-id="${esc(t.id)}" aria-label="Edit task">${ic('edit', 'sm')}</button>`}
    <button class="icon-btn" data-action="todo-del" data-id="${esc(t.id)}" aria-label="Delete task">${ic('trash', 'sm')}</button></div>`;
}
export function renderTodo() {
  const el = $('#tab-todo'); if (!el) return;
  const list = D.state.todos;
  const open = list.filter(t => !t.done).sort(byUrgency);
  const done = list.filter(t => t.done).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
  const pct = list.length ? Math.round((done.length / list.length) * 100) : 0;
  const keep = { text: $('#todo-text')?.value || '', due: $('#todo-due')?.value || '', pri: $('#todo-pri')?.value || 'normal' };
  el.innerHTML = `
    <div class="pagehead" data-cat="todo"><span class="ico">${ic('todo')}</span><div><h2>To-do list</h2><p>Add tasks and check them off as you go.</p></div></div>
    <form data-form="todo" class="card">
      <div class="row"><input id="todo-text" name="text" placeholder="Add a task…" maxlength="200" value="${esc(keep.text)}" required aria-label="New task"><button class="primary">${ic('plus', 'sm')} Add</button></div>
      <div class="row"><div><label for="todo-due">Due date (optional)</label><input id="todo-due" type="date" name="due" value="${esc(keep.due)}"></div>
        <div><label for="todo-pri">Priority</label><select id="todo-pri" name="pri"><option value="normal" ${keep.pri === 'normal' ? 'selected' : ''}>Normal</option><option value="high" ${keep.pri === 'high' ? 'selected' : ''}>High ★</option></select></div></div>
    </form>
    ${list.length ? `<div class="card"><div class="progtop"><b>${done.length} of ${list.length} done</b><span class="muted">${pct}%</span></div><div class="prog" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><i style="width:${pct}%"></i></div>
      ${list.length && !open.length ? '<p class="okline" style="margin-top:10px">All done. Nice work! 🎉</p>' : ''}</div>` : ''}
    <div class="card"><h3>${ic('todo')} To do</h3>${open.length ? open.map(todoRow).join('') : `<div class="empty">${ic('todo')}<p>${list.length ? 'Nothing left to do.' : 'No tasks yet. Add your first one above.'}</p></div>`}</div>
    ${done.length ? `<div class="card"><div class="progtop"><h3>${ic('check')} Completed (${done.length})</h3><button class="btn small" data-action="todo-clear">Clear completed</button></div>${done.map(todoRow).join('')}</div>` : ''}`;
  const box = $('#todo-edit-box, form[data-form="todoedit"] input'); if (box) { box.focus(); box.select(); }
}

async function addTodo({ text, due, pri }) {
  text = String(text || '').trim().slice(0, 200);
  if (!text) throw new Error('Type a task first.');
  const t = { id: newId(), text, done: false, due: /^\d{4}-\d{2}-\d{2}$/.test(due || '') ? due : '', pri: pri === 'high' ? 'high' : 'normal', createdAt: Date.now() };
  D.state.todos.push(t);
  await commit('todos');
  return t;
}
const findTodo = key => { const k = String(key || '').trim().toLowerCase(); return D.state.todos.find(t => t.id === key) || D.state.todos.find(t => t.text.toLowerCase() === k) || D.state.todos.find(t => k.length > 2 && t.text.toLowerCase().includes(k)); };
async function setDone(t, done) {
  t.done = !!done; t.doneAt = done ? Date.now() : 0;
  await commit('todos');
}

export const todoForms = {
  todo: async f => {
    await addTodo({ text: f.text.value, due: f.due.value, pri: f.pri.value });
    f.text.value = ''; f.due.value = ''; f.pri.value = 'normal';
    renderTodo(); $('#todo-text')?.focus();
  },
  todoedit: async f => {
    const t = D.state.todos.find(x => x.id === f.dataset.id); const text = f.text.value.trim();
    editingTodo = null;
    if (t && text) { t.text = text.slice(0, 200); await commit('todos'); }
    renderTodo();
  }
};
export const todoActions = {
  'todo-toggle': async b => { const t = D.state.todos.find(x => x.id === b.dataset.id); if (!t) return; await setDone(t, b.checked); renderTodo(); },
  'todo-del': async b => {
    const t = D.state.todos.find(x => x.id === b.dataset.id); if (!t) return;
    D.state.todos = D.state.todos.filter(x => x.id !== t.id); await commit('todos'); renderTodo();
  },
  'todo-edit': b => { editingTodo = b.dataset.id; renderTodo(); },
  'todo-edit-cancel': () => { editingTodo = null; renderTodo(); },
  'todo-clear': async () => {
    const n = D.state.todos.filter(t => t.done).length; if (!n || !confirm(`Remove ${n} completed task${n > 1 ? 's' : ''}?`)) return;
    D.state.todos = D.state.todos.filter(t => !t.done); await commit('todos'); renderTodo();
  }
};

// ================= Weekly schedule =================
const DAYS = [{ n: 1, s: 'Mon', l: 'Monday' }, { n: 2, s: 'Tue', l: 'Tuesday' }, { n: 3, s: 'Wed', l: 'Wednesday' }, { n: 4, s: 'Thu', l: 'Thursday' }, { n: 5, s: 'Fri', l: 'Friday' }, { n: 6, s: 'Sat', l: 'Saturday' }, { n: 0, s: 'Sun', l: 'Sunday' }];
const COLORS = [['blue', 'Blue'], ['green', 'Green'], ['amber', 'Orange'], ['pink', 'Pink'], ['teal', 'Teal'], ['slate', 'Gray']];
let schedDay = new Date().getDay();
let editingBlock = null; // a block id while editing
let ticker = null;

const toMin = t => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
const range = b => `${fmtTime12(b.start)} – ${fmtTime12(b.end)}`;
const forDay = d => D.state.schedule.filter(b => b.days.includes(d)).sort((a, b) => toMin(a.start) - toMin(b.start));

function blockCard(b, mark) {
  return `<div class="blk sc-${esc(b.color)} ${mark === 'now' ? 'now' : ''}"><div class="when">${esc(range(b))}</div>
    <div><b>${esc(b.title)}</b>${mark ? `<span class="badge2 ${mark === 'now' ? 'today' : ''}" style="margin-left:8px">${mark === 'now' ? 'Now' : 'Next up'}</span>` : ''}${b.note ? `<small class="muted" style="display:block">${esc(b.note)}</small>` : ''}${Array.isArray(b.reminders) && b.reminders.length ? `<small class="remnote">🔔 ${esc(Rem.summary(b.reminders, 'block'))}</small>` : ''}</div>
    <button class="icon-btn" data-action="sch-edit" data-id="${esc(b.id)}" aria-label="Edit ${esc(b.title)}">${ic('edit', 'sm')}</button></div>`;
}
function renderScheduleTop() {
  const el = $('#sch-top'); if (!el) return;
  const now = new Date(), today = now.getDay(), nowMin = now.getHours() * 60 + now.getMinutes();
  const blocks = forDay(schedDay);
  let nextId = null;
  if (schedDay === today) nextId = (blocks.find(b => toMin(b.start) > nowMin) || {}).id;
  const dayName = DAYS.find(d => d.n === schedDay).l;
  el.innerHTML = `
    <div class="daychips" role="tablist" aria-label="Day of the week">${DAYS.map(d => `<button class="daychip ${d.n === schedDay ? 'on' : ''}" data-action="sch-pick" data-d="${d.n}" role="tab" aria-selected="${d.n === schedDay}">${d.s}${d.n === today ? '<small>today</small>' : ''}</button>`).join('')}</div>
    <div class="card"><h3>${ic('clock')} ${esc(dayName)}${schedDay === today ? ' (today)' : ''}</h3>
      ${blocks.length ? blocks.map(b => blockCard(b, schedDay === today && nowMin >= toMin(b.start) && nowMin < toMin(b.end) ? 'now' : b.id === nextId ? 'next' : '')).join('')
        : `<div class="empty">${ic('clock')}<p>Nothing scheduled for ${esc(dayName)}.</p></div>`}
    </div>
    <div class="card"><h3>${ic('cal')} Whole week</h3><div class="weekgrid">${DAYS.map(d => `<div class="wcol ${d.n === today ? 'today' : ''}"><h4>${d.s}</h4><div class="wb">${forDay(d.n).map(b => `<div class="wblk sc-${esc(b.color)}" data-action="sch-edit" data-id="${esc(b.id)}" role="button" tabindex="0"><b>${esc(fmtTime12(b.start))}</b><br>${esc(b.title)}</div>`).join('') || '<span class="muted">–</span>'}</div></div>`).join('')}</div></div>`;
}
function renderScheduleForm() {
  const el = $('#sch-form'); if (!el) return;
  const b = editingBlock ? D.state.schedule.find(x => x.id === editingBlock) : null;
  const days = b ? b.days : [schedDay];
  const color = b ? b.color : 'blue';
  el.innerHTML = `<form data-form="block" class="card" id="sch-card"><h3>${ic(b ? 'edit' : 'plus')} ${b ? 'Edit this block' : 'Add to your schedule'}</h3>
    <label for="sch-title">What is it?</label><input id="sch-title" name="title" maxlength="80" placeholder="Math class, Study, Practice…" value="${esc(b ? b.title : '')}" required>
    <label>Days</label><input type="hidden" name="days" value="${days.join(',')}">
    <div class="pickrow" id="sch-days">${DAYS.map(d => `<button type="button" class="chip ${days.includes(d.n) ? 'on' : ''}" data-action="sch-day-toggle" data-d="${d.n}" data-cat="schedule">${d.s}</button>`).join('')}</div>
    <div class="pickrow" style="margin-top:8px"><button type="button" class="chip" data-action="sch-day-preset" data-p="weekdays">Weekdays</button><button type="button" class="chip" data-action="sch-day-preset" data-p="weekends">Weekends</button><button type="button" class="chip" data-action="sch-day-preset" data-p="all">Every day</button></div>
    <div class="row"><div><label for="sch-start">Starts</label><input id="sch-start" type="time" name="start" value="${esc(b ? b.start : '09:00')}" required></div>
      <div><label for="sch-end">Ends</label><input id="sch-end" type="time" name="end" value="${esc(b ? b.end : '10:00')}" required></div></div>
    <label>Reminders <span class="muted">(you can add several)</span></label>${Rem.pickerHTML('blk-rem', b ? (b.reminders || []) : Rem.defaultsFor(D.state.profile, 'block'), 'block')}
    <p class="muted" style="margin-top:6px">Alerts come from this app${D.state.profile?.linked?.calendar ? ', Google Calendar' : ''}${D.state.profile?.calToken ? ' and Apple Calendar' : ''}.</p>
    ${!b && D.state.profile?.linked?.calendar ? '<label class="check"><input type="checkbox" name="gcal" checked> Also add a copy to my Google Calendar</label>' : ''}
    ${!b && D.state.profile?.calToken ? '<label class="check"><input type="checkbox" name="apple" checked> Also add a copy to my Apple Calendar</label>' : ''}
    <label>Color</label><input type="hidden" name="color" value="${esc(color)}">
    <div class="pickrow" id="sch-colors">${COLORS.map(([k, n]) => `<button type="button" class="colorchip sc-${k} ${k === color ? 'on' : ''}" data-action="sch-color" data-c="${k}" aria-label="${n}"></button>`).join('')}</div>
    <label for="sch-note">Note (optional)</label><input id="sch-note" name="note" maxlength="120" value="${esc(b ? b.note || '' : '')}" placeholder="Room 204, bring calculator…">
    <button class="primary">${ic('check', 'sm')} ${b ? 'Save changes' : 'Add to schedule'}</button>
    ${b ? '<div class="row" style="margin-top:10px"><button type="button" class="btn danger" data-action="sch-del">Delete this block</button><button type="button" class="btn" data-action="sch-cancel">Cancel</button></div>' : ''}</form>`;
}
export function renderSchedule() {
  const el = $('#tab-schedule'); if (!el) return;
  if (!$('#sch-top')) {
    el.innerHTML = `<div class="pagehead" data-cat="schedule"><span class="ico">${ic('clock')}</span><div><h2>Schedule</h2><p>Your week: classes, practice, study time.</p></div></div><div id="sch-top"></div><div id="sch-form"></div>`;
  }
  renderScheduleTop(); renderScheduleForm();
  clearInterval(ticker);
  ticker = setInterval(() => { if (D.state.tab === 'schedule') renderScheduleTop(); }, 60000); // keep "Now" and "Next up" current
}

function parseDays(v) {
  const names = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
  const out = new Set();
  for (const x of Array.isArray(v) ? v : [v]) {
    const s = String(x).trim().toLowerCase();
    if (/^[0-6]$/.test(s)) out.add(+s);
    else if (/^(daily|every ?day|all)$/.test(s)) [0, 1, 2, 3, 4, 5, 6].forEach(n => out.add(n));
    else if (/^weekdays?$/.test(s)) [1, 2, 3, 4, 5].forEach(n => out.add(n));
    else if (/^weekends?$/.test(s)) [0, 6].forEach(n => out.add(n));
    else if (names[s.slice(0, 3)] !== undefined) out.add(names[s.slice(0, 3)]);
  }
  return [...out].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
}
function overlaps(block) {
  const s = toMin(block.start), e = toMin(block.end);
  return D.state.schedule.filter(o => o.id !== block.id && o.days.some(d => block.days.includes(d)) && s < toMin(o.end) && toMin(o.start) < e);
}
const RULE = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const gLinked = () => !!D.state.profile?.linked?.calendar;
// What Google Calendar needs for a weekly block: the first matching date from today, and the weekly rule.
function googleBlock(b) {
  const d = new Date(); for (let i = 0; i < 7 && !b.days.includes(d.getDay()); i++) d.setDate(d.getDate() + 1);
  return { title: b.title, date: toISO(d), time: b.start, endTime: b.end, description: b.note || undefined, reminders: b.reminders, rrule: `RRULE:FREQ=WEEKLY;BYDAY=${b.days.map(n => RULE[n]).join(',')}` };
}
async function saveBlock(data, id, opts = {}) {
  const title = String(data.title || '').trim().slice(0, 80);
  const days = parseDays(data.days);
  if (!title) throw new Error('Give the block a name.');
  if (!days.length) throw new Error('Pick at least one day.');
  if (!/^\d{2}:\d{2}$/.test(data.start || '') || !/^\d{2}:\d{2}$/.test(data.end || '')) throw new Error('Pick a start and end time.');
  if (toMin(data.end) <= toMin(data.start)) throw new Error('The end time must be after the start time.');
  const color = COLORS.some(([k]) => k === data.color) ? data.color : 'blue';
  const reminders = Rem.norm(Array.isArray(data.reminders) ? data.reminders : Rem.defaultsFor(D.state.profile, 'block'));
  const i = D.state.schedule.findIndex(b => b.id === (id || ''));
  const old = i >= 0 ? D.state.schedule[i] : null;
  const block = { id: id || newId(), title, days, start: data.start, end: data.end, color, note: String(data.note || '').trim().slice(0, 120), reminders, apple: old ? old.apple !== false : opts.apple !== false, ...(old?.gcalId ? { gcalId: old.gcalId } : {}) };
  // Google Calendar: a new block is copied if asked; an existing copy always follows the changes
  let gnote = '';
  try {
    if (old?.gcalId) { if (gLinked()) await G.updateCalendarEvent(old.gcalId, googleBlock(block)); }
    else if (opts.gcal && gLinked()) { const ev = await G.addCalendarEvent(googleBlock(block)); if (ev?.id) block.gcalId = ev.id; }
  } catch (e) { gnote = `Saved here, but Google Calendar failed: ${e.message}`; }
  if (i >= 0) D.state.schedule[i] = block; else D.state.schedule.push(block);
  await commit('schedule');
  D.onScheduleChange?.();
  return { block, clash: overlaps(block), gnote };
}

// If the block was copied to Google Calendar, remove it there too. Returns a message to show, or ''.
async function dropFromGoogle(b) {
  if (!b.gcalId) return '';
  if (!gLinked()) return "Deleted here. It's still in your Google Calendar because Google Calendar isn't linked in Settings.";
  try { await G.deleteCalendarEvent(b.gcalId); return 'Deleted here and from your Google Calendar.'; }
  catch (e) { return `Deleted here, but I couldn't remove it from Google Calendar (${e.message}).`; }
}
export const scheduleForms = {
  block: async f => {
    let reminders = []; try { reminders = JSON.parse(f.reminders.value || '[]'); } catch {}
    const { clash, gnote } = await saveBlock({ title: f.title.value, days: f.days.value.split(','), start: f.start.value, end: f.end.value, color: f.color.value, note: f.note.value, reminders }, editingBlock, { gcal: !!f.gcal?.checked, apple: f.apple ? f.apple.checked : true });
    const wasEdit = !!editingBlock; editingBlock = null;
    if (!wasEdit) schedDay = parseDays(f.days.value.split(','))[0] ?? schedDay;
    renderSchedule();
    D.toast(gnote || (clash.length ? `Saved. Heads up: it overlaps with “${clash[0].title}”.` : wasEdit ? 'Changes saved ✓' : 'Added to your schedule ✓'));
  }
};
export const scheduleActions = {
  'sch-pick': b => { schedDay = +b.dataset.d; renderScheduleTop(); },
  'sch-day-toggle': b => {
    b.classList.toggle('on');
    const f = b.closest('form'); f.days.value = $$('#sch-days .chip.on[data-d]', f).map(x => x.dataset.d).join(',');
  },
  'sch-day-preset': b => {
    const set = b.dataset.p === 'weekdays' ? [1, 2, 3, 4, 5] : b.dataset.p === 'weekends' ? [6, 0] : [0, 1, 2, 3, 4, 5, 6];
    const f = b.closest('form'); f.days.value = set.join(',');
    $$('#sch-days .chip[data-d]', f).forEach(x => x.classList.toggle('on', set.includes(+x.dataset.d)));
  },
  'sch-color': b => { const f = b.closest('form'); f.color.value = b.dataset.c; $$('#sch-colors .colorchip', f).forEach(x => x.classList.toggle('on', x === b)); },
  'sch-edit': b => { editingBlock = b.dataset.id; renderScheduleForm(); $('#sch-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); },
  'sch-cancel': () => { editingBlock = null; renderScheduleForm(); },
  'sch-del': async () => {
    const b = D.state.schedule.find(x => x.id === editingBlock); const copies = [gLinked() && b?.gcalId ? "Google Calendar" : "", D.state.profile?.calToken && b?.apple !== false ? 'Apple Calendar' : ''].filter(Boolean).join(' and ');
    if (!b || !confirm(`Delete “${b.title}” from your schedule?${copies ? ` It will also be removed from your ${copies}.` : ''}`)) return;
    const g = await dropFromGoogle(b);
    D.state.schedule = D.state.schedule.filter(x => x.id !== b.id); editingBlock = null; await commit('schedule'); D.onScheduleChange?.(); renderSchedule(); D.toast((g || 'Deleted.') + (D.state.profile?.calToken && b.apple !== false ? ' It will also disappear from Apple Calendar when it next refreshes.' : ''));
  }
};

export const planActions = { ...todoActions, ...scheduleActions };
export const planForms = { ...todoForms, ...scheduleForms };

// ================= used by the AI assistant =================
export const api = {
  async addTodo(o) { const t = await addTodo(o); if (D.state.tab === 'todo') renderTodo(); return { id: t.id, text: t.text, due: t.due || null, priority: t.pri }; },
  listTodos(includeDone) { return D.state.todos.filter(t => includeDone || !t.done).sort(byUrgency).map(t => ({ id: t.id, text: t.text, done: t.done, due: t.due || null, priority: t.pri })); },
  async setTodoDone(key, done = true) { const t = findTodo(key); if (!t) return { found: false }; await setDone(t, done); if (D.state.tab === 'todo') renderTodo(); return { found: true, text: t.text, done: t.done }; },
  async deleteTodo(key) { const t = findTodo(key); if (!t) return { deleted: false }; D.state.todos = D.state.todos.filter(x => x.id !== t.id); await commit('todos'); if (D.state.tab === 'todo') renderTodo(); return { deleted: true, text: t.text }; },
  async addBlock(o) {
    const { block, clash, gnote } = await saveBlock({ title: o.title, days: o.days, start: normTime(o.start), end: normTime(o.end), color: o.color, note: o.note, reminders: Array.isArray(o.reminders) ? o.reminders : undefined }, undefined, { gcal: gLinked(), apple: true });
    if (D.state.tab === 'schedule') renderSchedule();
    return { id: block.id, title: block.title, days: block.days.map(n => DAYS.find(d => d.n === n).s), start: block.start, end: block.end, reminders_minutes_before: block.reminders, google_calendar: block.gcalId ? 'also added' : gLinked() ? (gnote || 'not added') : 'not linked', overlaps: clash.map(c => c.title) };
  },
  listBlocks() { return D.state.schedule.map(b => ({ id: b.id, title: b.title, days: b.days.map(n => DAYS.find(d => d.n === n).s), start: b.start, end: b.end, note: b.note || '' })); },
  async deleteBlock(key) {
    const k = String(key || '').trim().toLowerCase();
    const b = D.state.schedule.find(x => x.id === key) || D.state.schedule.find(x => x.title.toLowerCase() === k);
    if (!b) return { deleted: false };
    await dropFromGoogle(b);
    D.state.schedule = D.state.schedule.filter(x => x.id !== b.id); await commit('schedule'); D.onScheduleChange?.();
    if (D.state.tab === 'schedule') renderSchedule();
    return { deleted: true, title: b.title };
  }
};
function normTime(t) {
  const m = String(t ?? '').trim().toLowerCase().match(/^(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?$/);
  if (!m) return null;
  let h = +m[1]; const mi = +(m[2] || 0); const ap = m[3];
  if (ap) { if (h < 1 || h > 12) return null; h = (h % 12) + (ap[0] === 'p' ? 12 : 0); }
  if (h > 23 || mi > 59) return null;
  return String(h).padStart(2, '0') + ':' + String(mi).padStart(2, '0');
}

// a short text for the AI's context message
export function planContext() {
  const today = todayISO();
  const open = D.state.todos.filter(t => !t.done).sort(byUrgency).slice(0, 12).map(t => `- ${t.text}${t.due ? ` (due ${t.due}${t.due < today ? ', OVERDUE' : ''})` : ''}${t.pri === 'high' ? ' [high priority]' : ''} [id ${t.id}]`);
  const dow = new Date().getDay();
  const sched = forDay(dow).map(b => `- ${b.start}-${b.end} ${b.title} [id ${b.id}]`);
  return `Open to-dos:\n${open.join('\n') || 'none'}\n\nToday's schedule (weekly, repeats):\n${sched.join('\n') || 'nothing scheduled'}`;
}
