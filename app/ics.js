// Builds the private calendar file (iCalendar) of a student's events and weekly schedule for Apple Calendar & friends.
const esc = s => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const fold = line => { const out = []; while (line.length > 74) { out.push(line.slice(0, 74)); line = ' ' + line.slice(74); } out.push(line); return out.join('\r\n'); };
const nextDay = iso => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };

export function buildICS(deadlines, schedule = []) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Hourglass//Events//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'X-WR-CALNAME:Hourglass', 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H'];
  for (const d of deadlines) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date || '')) continue;
    const day = d.date.replace(/-/g, '');
    L.push('BEGIN:VEVENT', `UID:${d.id}@hourglass`, `DTSTAMP:${stamp}`, `SUMMARY:${esc(d.title)}`);
    if (/^\d{2}:\d{2}$/.test(d.time || '')) L.push(`DTSTART:${day}T${d.time.replace(':', '')}00`, 'DURATION:PT30M');
    else L.push(`DTSTART;VALUE=DATE:${day}`, `DTEND;VALUE=DATE:${nextDay(d.date).replace(/-/g, '')}`);
    const timed = /^\d{2}:\d{2}$/.test(d.time || '');
    L.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(d.title + (timed ? ' starts in 30 minutes' : ' is tomorrow'))}`, timed ? 'TRIGGER:-PT30M' : 'TRIGGER:-P1D', 'END:VALARM', 'END:VEVENT');
  }
  // weekly schedule blocks repeat every week on their days
  const CODE = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
  const pad = n => String(n).padStart(2, '0');
  for (const b of schedule) {
    if (!Array.isArray(b.days) || !b.days.length || !/^\d{2}:\d{2}$/.test(b.start || '') || !/^\d{2}:\d{2}$/.test(b.end || '')) continue;
    const d = new Date(); // first date, within the next 7 days, that falls on one of the block's days
    for (let i = 0; i < 7 && !b.days.includes(d.getDay()); i++) d.setDate(d.getDate() + 1);
    const day = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
    L.push('BEGIN:VEVENT', `UID:sch_${b.id}@hourglass`, `DTSTAMP:${stamp}`, `SUMMARY:${esc(b.title)}`,
      `DTSTART:${day}T${b.start.replace(':', '')}00`, `DTEND:${day}T${b.end.replace(':', '')}00`,
      `RRULE:FREQ=WEEKLY;BYDAY=${b.days.map(n => CODE[n]).join(',')}`, ...(b.note ? [`DESCRIPTION:${esc(b.note)}`] : []), 'END:VEVENT');
  }
  L.push('END:VCALENDAR');
  return L.map(fold).join('\r\n');
}
