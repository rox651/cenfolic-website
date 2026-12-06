import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { loadImportantDates, parseCalendar, readPublicCalendar } from '../src/helpers/importantDatesCalendar.mjs';

const now = new Date('2026-12-06T17:00:00Z');
const url = 'https://calendar.google.com/calendar/ical/editorial%40example.org/public/basic.ics';
const local = [{ name: 'Reunión de equipo', details: 'Ficha local', due: new Date('2026-12-19'), dueString: '19 DICIEMBRE' }];
const ics = await readFile(new URL('./fixtures/google-calendar-editorial.ics', import.meta.url), 'utf8');
const empty = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Tests//EN\r\nEND:VCALENDAR\r\n';
const options = (mode, content = ics) => ({
  mode, url, now, report: () => {}, fetcher: async () => new Response(content),
});

test('local por defecto usa las fichas originales sin acceder al transporte', async () => {
  const result = await loadImportantDates(local, { url, fetcher: () => assert.fail('No debe descargar') });
  assert.equal(result.dates, local);
  assert.equal(result.calendarLoaded, false);
});
test('calendario: normaliza UTC, día completo y Santiago; omite vencidos, privados y cancelados', () => {
  const dates = parseCalendar(ics, now);
  assert.deepEqual(dates.map(x => x.name), ['Serie', 'Serie reprogramada', 'Reunión de equipo', 'Feria, música']);
  assert.equal(dates.find(x => x.name === 'Reunión de equipo').due.toISOString(), '2026-12-19T21:00:00.000Z');
  const feria = dates.at(-1);
  assert.equal(feria.day, '2026-12-20');
  assert.equal(feria.details, 'Auditorio · Descripción con acentos');
});
test('merge elimina duplicado por título y día y mantiene la ficha local', async () => {
  const result = await loadImportantDates(local, options('merge'));
  assert.equal(result.dates.filter(x => x.name === local[0].name).length, 1);
  assert.equal(result.dates.find(x => x.name === local[0].name), local[0]);
  assert.equal(result.calendarLoaded, true);
});
test('calendar reemplaza local incluso con feed válido vacío', async () => {
  const result = await loadImportantDates(local, options('calendar', empty));
  assert.deepEqual(result, { dates: [], calendarLoaded: true });
});
test('fallos de HTTP, de parseo o de configuración vuelven a local', async () => {
  for (const opt of [
    { ...options('calendar'), url: '' },
    { ...options('merge'), fetcher: async () => new Response(null, { status: 503 }) },
    options('calendar', '<html>Autenticación</html>'),
    { ...options('calendar'), fetcher: async () => { throw new Error('red'); } },
  ]) {
    assert.deepEqual(await loadImportantDates(local, opt), { dates: local, calendarLoaded: false });
  }
});
test('solo descarga el feed público de Google y no permite redirecciones', async () => {
  for (const invalid of [
    'https://calendar.google.com/calendar/ical/editor%40example.org/private-secret/basic.ics',
    'https://otro.example/calendar/ical/editor%40example.org/public/basic.ics',
    'https://calendar.google.com:8443/calendar/ical/editor%40example.org/public/basic.ics',
    'http://calendar.google.com/calendar/ical/editor%40example.org/public/basic.ics',
  ]) await assert.rejects(readPublicCalendar(invalid, () => assert.fail('No enviar')));
  assert.equal(await readPublicCalendar(url, async (target, init) => {
    assert.equal(String(target), url);
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal instanceof AbortSignal);
    return new Response(empty);
  }), empty);
});
test('rechaza un feed que supere el límite de tamaño', async () => {
  await assert.rejects(readPublicCalendar(url, async () => new Response('x'.repeat(1024 * 1024 + 1))));
});

const congressCalendar = empty.replace('END:VCALENDAR', [
  'BEGIN:VEVENT', 'UID:gi@example.org', 'DTSTAMP:20261206T170000Z',
  'DTSTART;VALUE=DATE:20270109', 'DTEND;VALUE=DATE:20270110',
  'SUMMARY:Congreso GI', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:ct@example.org', 'DTSTAMP:20261206T170000Z',
  'DTSTART;VALUE=DATE:20270113', 'DTEND;VALUE=DATE:20270118',
  'SUMMARY:Congreso CT', 'END:VEVENT', 'END:VCALENDAR',
].join('\r\n'));

test('un evento de un solo día conserva una única fecha', () => {
  const [gi] = parseCalendar(congressCalendar, now).filter(date => date.name === 'Congreso GI');
  assert.equal(gi.dueString, '9 de enero de 2027');
});
test('un congreso de varios días produce una tarjeta con fin inclusivo, nunca una por día', () => {
  const cards = parseCalendar(congressCalendar, now).filter(date => date.name === 'Congreso CT');
  assert.equal(cards.length, 1);
  assert.equal(cards[0].dueString, '13 al 17 de enero de 2027');
});
test('el congreso sigue visible en su último día y no en el siguiente, hora de Chile', () => {
  const live = new Date('2027-01-18T02:59:59Z');
  const expired = new Date('2027-01-18T03:00:00Z');
  assert.equal(parseCalendar(congressCalendar, live).filter(date => date.name === 'Congreso CT').length, 1);
  assert.equal(parseCalendar(congressCalendar, expired).filter(date => date.name === 'Congreso CT').length, 0);
});
test('un rango que cruza el mes y año muestra los dos extremos sin duplicar la tarjeta', () => {
  const source = congressCalendar.replace('20270113', '20261230').replace('20270118', '20270103');
  const cards = parseCalendar(source, now).filter(date => date.name === 'Congreso CT');
  assert.equal(cards.length, 1);
  assert.equal(cards[0].dueString, '30 de diciembre de 2026 al 2 de enero de 2027');
});
