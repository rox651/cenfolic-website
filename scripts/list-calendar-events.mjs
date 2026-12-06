import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import ical from 'node-ical';
import { readPublicCalendar, parseCalendar } from '../src/helpers/importantDatesCalendar.mjs';

const KEY = 'IMPORTANT_DATES_ICS_URL';
async function calendarUrl() {
  if (process.env[KEY]) return process.env[KEY];
  const file = await readFile(new URL('../.env', import.meta.url), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  const line = file.split(/\r?\n/u).find(entry => /^\s*(?:export\s+)?IMPORTANT_DATES_ICS_URL\s*=/u.test(entry));
  return line ? parseEnv(line)[KEY] : undefined;
}

const stringValue = property => typeof property === 'string' ? property : (property?.val ?? '');
function eventDate(date) {
  if (!(date instanceof Date) || !Number.isFinite(+date)) return null;
  if (!date.dateOnly) return date.toISOString();
  return date.tz
    ? new Intl.DateTimeFormat('en-CA', { timeZone: date.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
    : date.toISOString().slice(0, 10);
}

try {
  const url = await calendarUrl();
  if (!url) {
    console.error('Falta IMPORTANT_DATES_ICS_URL en el entorno o en el .env de la rama.');
    process.exitCode = 2;
  } else {
    const raw = await readPublicCalendar(url);
    const now = new Date();
    const cards = parseCalendar(raw, now);
    const components = ical.sync.parseICS(raw);
    const feed = Object.values(components).filter(item => item?.type === 'VEVENT');
    const events = feed
      .filter(item => !['PRIVATE', 'CONFIDENTIAL'].includes(String(item.class ?? '').toUpperCase()))
      .map(item => ({
        titulo: stringValue(item.summary),
        inicio: eventDate(item.start),
        finExclusivo: eventDate(item.end),
        todoElDia: item.datetype === 'date' || Boolean(item.start?.dateOnly),
        estado: item.status ?? null,
        recurrente: Boolean(item.rrule),
      }))
      .sort((a, b) => (a.inicio ?? '').localeCompare(b.inicio ?? ''));
    console.log(JSON.stringify({
      calendario: components.vcalendar?.['WR-CALNAME'] ?? null,
      revisadoEn: now.toISOString(),
      cantidadEnFeed: feed.length,
      eventos: events,
      cantidadTarjetas: cards.length,
      tarjetasProximos90Dias: cards.map(({ name, dueString }) => ({ titulo: name, fecha: dueString })),
    }, null, 2));
  }
} catch {
  console.error('No pude leer el calendario público. Verifica que IMPORTANT_DATES_ICS_URL sea la dirección pública iCal de Google y que el calendario sea accesible.');
  process.exitCode = 1;
}
