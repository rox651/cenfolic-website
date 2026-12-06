import ical from 'node-ical';

const TZ = 'America/Santiago';
const DAY = 86_400_000;
const MAX_BYTES = 1024 * 1024;
const dateParts = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const dayLabel = new Intl.DateTimeFormat('es-CL', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });
const hourLabel = new Intl.DateTimeFormat('es-CL', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const localDay = date => dateParts.format(date);
const isoDay = date => date.toISOString().slice(0, 10);
const fullDay = date => date.tz
  ? new Intl.DateTimeFormat('en-CA', { timeZone: date.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
  : isoDay(date);
// iCalendar's all-day DTEND is a civil date not part of the event.
const noonUTC = day => new Date(day + 'T12:00:00Z');
const calendarLabel = (day, slot) => {
  const first = dayLabel.format(noonUTC(day));
  if (!slot.isFullDay) return first + ' · ' + hourLabel.format(slot.start);
  const lastDay = isoDay(new Date(+noonUTC(fullDay(slot.end)) - DAY));
  if (lastDay <= day) return first;
  const last = dayLabel.format(noonUTC(lastDay));
  return day.slice(0, 7) === lastDay.slice(0, 7)
    ? Number(day.slice(-2)) + ' al ' + last
    : first + ' al ' + last;
};
const clean = property => {
  const value = typeof property === 'string' ? property : property?.val;
  return typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim().slice(0, 300) : '';
};

export async function readPublicCalendar(raw, fetcher = fetch) {
  const url = new URL(raw);
  if (url.origin !== 'https://calendar.google.com' || url.username || url.password ||
      url.search || url.hash || !/^\/calendar\/ical\/[^/]+\/public\/basic\.ics$/u.test(url.pathname)) {
    throw new Error('Se requiere la dirección iCal pública de Google Calendar');
  }
  const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(5000), headers: { accept: 'text/calendar' } });
  if (!response.ok || !response.body) throw new Error('No se pudo leer el calendario');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let content = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) throw new Error('Calendario demasiado grande');
      content += decoder.decode(value, { stream: true });
    }
    return content + decoder.decode();
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

export function parseCalendar(content, now) {
  const source = content.trim();
  if (!/^BEGIN:VCALENDAR\r?\n/iu.test(source) || !/\r?\nEND:VCALENDAR$/iu.test(source)) {
    throw new Error('Se esperaba un calendario iCalendar');
  }
  const parsed = ical.sync.parseICS(source);
  if (String(parsed.vcalendar?.version) !== '2.0') throw new Error('Se esperaba iCalendar 2.0');
  const until = new Date(+now + 90 * DAY);
  const dates = [];
  let instances = 0;
  for (const event of Object.values(parsed)) {
    if (event?.type !== 'VEVENT' || !(event.start instanceof Date) || !Number.isFinite(+event.start)) continue;
    const slots = ical.expandRecurringEvent(event, {
      from: new Date(+now - 2 * DAY), to: until, expandOngoing: true, maxIterations: 500,
    });
    instances += slots.length;
    if (instances > 2000) throw new Error('Demasiadas ocurrencias');
    for (const slot of slots) {
      if (slot.event.status === 'CANCELLED' ||
          ['PRIVATE', 'CONFIDENTIAL'].includes(String(slot.event.class ?? event.class ?? '').toUpperCase())) continue;
      const name = clean(slot.summary);
      if (!name) continue;
      const day = slot.isFullDay ? fullDay(slot.start) : localDay(slot.start);
      if (slot.isFullDay ? fullDay(slot.end) <= localDay(now) : (+slot.start < +now && +slot.end <= +now)) continue;
      const details = [clean(slot.event.location), clean(slot.event.description)].filter(Boolean).join(' · ');
      dates.push({
        name, day, due: slot.start,
        dueString: calendarLabel(day, slot),
        details,
      });
    }
  }
  return dates.sort((a, b) => +a.due - +b.due || a.name.localeCompare(b.name, 'es'));
}

const matchKey = (event, day) => day + ':' + event.name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/gu, ' ').trim();

export async function loadImportantDates(local, {
  mode = 'local', url, now = new Date(), fetcher = fetch, report = console.warn,
} = {}) {
  const fallback = { dates: local, calendarLoaded: false };
  if (mode === '' || mode === 'local') return fallback;
  if (!['merge', 'calendar'].includes(mode) || !url) {
    report('Fechas importantes: configuración iCal incompleta; se usan las fechas locales.');
    return fallback;
  }
  try {
    const incoming = parseCalendar(await readPublicCalendar(url, fetcher), now);
    if (mode === 'calendar') return { dates: incoming, calendarLoaded: true };
    // The local catalogue stores editorial dates as ISO dates at UTC midnight.
    const upcomingLocal = local.filter(event => isoDay(event.due) >= localDay(now));
    const localKeys = new Set(upcomingLocal.map(event => matchKey(event, isoDay(event.due))));
    return {
      dates: [...upcomingLocal, ...incoming.filter(event => !localKeys.has(matchKey(event, event.day)))],
      calendarLoaded: true,
    };
  } catch {
    report('Fechas importantes: calendario no disponible; se usan las fechas locales.');
    return fallback;
  }
}
