// Small shared helpers (no browser or network code, so they can be tested anywhere).

export const pad = n => String(n).padStart(2, '0');
export const toISO = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const fromISO = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
export const todayISO = () => toISO(new Date());
// Events that repeat: every year, every month (same day of the month) or every 2 weeks.
// Days that don't exist (Feb 29 in a normal year, the 31st in a short month) are skipped, like Google and Apple do.
export const REPEATS = {
  yearly: { label: 'every year', rule: 'FREQ=YEARLY' },
  monthly: { label: 'every month', rule: 'FREQ=MONTHLY' },
  biweekly: { label: 'every 2 weeks', rule: 'FREQ=WEEKLY;INTERVAL=2' }
};
export const normRepeat = v => (REPEATS[v] ? v : '');
export const validDay = iso => fromISO(iso).getMonth() + 1 === +iso.slice(5, 7);
// Does the event (starting on d.date, maybe repeating) fall on this date?
export function occursOn(d, iso) {
  if (!d.repeat || !REPEATS[d.repeat]) return d.date === iso;
  if (iso < d.date) return false;
  if (d.repeat === 'yearly') return iso.slice(5) === d.date.slice(5);
  if (d.repeat === 'monthly') return iso.slice(8) === d.date.slice(8);
  return daysBetween(d.date, iso) % 14 === 0;
}
// The date the event next falls on (on or after `from`), or null.
export function nextOcc(d, from) {
  if (!d.repeat || !REPEATS[d.repeat]) return d.date;
  if (from <= d.date) return d.date;
  if (d.repeat === 'biweekly') return addDays(d.date, Math.ceil(daysBetween(d.date, from) / 14) * 14);
  if (d.repeat === 'monthly') {
    let y = +from.slice(0, 4), m = +from.slice(5, 7);
    for (let i = 0; i < 24; i++, m++) { if (m > 12) { m = 1; y++; } const iso = `${y}-${String(m).padStart(2, '0')}-${d.date.slice(8)}`; if (iso >= from && validDay(iso)) return iso; }
    return null;
  }
  const md = d.date.slice(5);
  for (let y = +from.slice(0, 4); y < +from.slice(0, 4) + 9; y++) { const iso = `${y}-${md}`; if (iso >= from && validDay(iso)) return iso; }
  return null;
}
export const addDays = (iso, n) => { const d = fromISO(iso); d.setDate(d.getDate() + n); return toISO(d); };
export const daysBetween = (a, b) => Math.round((fromISO(b) - fromISO(a)) / 86400000);
export const localDT = d => `${toISO(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:00`;

export const fmtDate = iso => fromISO(iso).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
export const shortDate = iso => { const [, m, d] = iso.split('-').map(Number); return `${m}/${d}`; };

export function fmtHM(hours) {
  const t = Math.round(hours * 60);
  const h = Math.floor(t / 60), m = t % 60;
  return h && m ? `${h}h ${m}m` : h ? `${h}h` : `${m}m`;
}

export function fmtTime12(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return `${h % 12 || 12}:${pad(m)} ${h < 12 ? 'AM' : 'PM'}`;
}

export const capFirst = s => (s ? s[0].toUpperCase() + s.slice(1) : s);

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const nl = s => esc(s).replace(/\n/g, '<br>');

export const normalizeId = s => String(s || '').trim().toLowerCase();
export const validId = s => /^[a-z0-9._]{3,20}$/.test(s);

// Random study code used in the research sheet instead of the User ID.
export function genCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return 'P-' + [...bytes].map(b => chars[b % chars.length]).join('');
}

// Averages over the last `days` days (or all time when days is falsy).
export function windowStats(points, days, today) {
  const start = days ? addDays(today, -(days - 1)) : '0000-00-00';
  const w = points.filter(p => p.date >= start && p.date <= today);
  const avg = a => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
  return {
    count: w.length,
    avgHours: avg(w.map(p => p.hours)),
    avgRating: avg(w.filter(p => p.rating != null).map(p => p.rating))
  };
}

// Makes an email end with exactly ONE closing ("Best regards," + the student's name), whatever the AI wrote.
// Handles "Thank you,\nSincerely,\nName", a closing the AI wrote plus a second one, and a missing closing.
const CLOSE = /^(?:(?:with )?(?:best|kind|warm|warmest|sincere|many|heartfelt|fond)?\s?(?:regards|wishes|thanks|appreciation)|sincerely(?: yours)?|yours (?:sincerely|truly|faithfully)|respectfully(?: yours)?|best|thanks(?: again| so much| in advance)?|thank you(?: so much| again| very much| in advance)?|cheers|take care|all the best|warmly|gratefully|cordially|talk soon|see you (?:soon|then))\W*$/i;
const shortLine = l => l.length > 0 && l.length <= 40 && !/[.!?]$/.test(l);
export function tidyEmail(body, name = '') {
  let b = String(body || '').trim();
  name = String(name || '').trim();
  if (!/^(dear|hi|hello|hey|good (morning|afternoon|evening))\b/i.test(b)) b = 'Hello,\n\n' + b;
  const lines = b.split('\n').map(l => l.replace(/\s+$/, ''));
  // the LAST closing line that is followed only by a short signature (at most 2 short lines)
  let L = -1;
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 8); i--) {
    if (!CLOSE.test(lines[i].trim())) continue;
    const after = lines.slice(i + 1).map(l => l.trim()).filter(Boolean);
    if (after.length <= 2 && after.every(shortLine)) { L = i; break; }
  }
  if (L < 0) return b + '\n\nBest regards,' + (name ? '\n' + name : '');
  const sig = lines.slice(L + 1).map(l => l.trim()).filter(Boolean);
  // drop earlier closings stacked right above it (and the name lines under them)
  let cut = L;
  for (let i = L - 1; i >= 0; i--) {
    const t = lines[i].trim();
    if (!t) continue;
    if (CLOSE.test(t) || (shortLine(t) && i > 0 && lines.slice(0, i).reverse().find(x => x.trim()) && CLOSE.test(lines.slice(0, i).reverse().find(x => x.trim()).trim()))) { cut = i; continue; }
    break;
  }
  const head = lines.slice(0, cut).join('\n').trimEnd();
  const who = name || sig.join(' ');
  return head + '\n\n' + lines[L].trim() + (who ? '\n' + who : '');
}
