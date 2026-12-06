# Spec: Google Calendar en Fechas importantes

## Objetivo
Conservar las fechas locales de Cenfolic como fuente por defecto. Permitir que el sitio combine esas fechas con un Google Calendar editorial o que use el calendario como fuente principal, sin cambiar el diseño de las tarjetas ni el sistema de despliegue.

## Contrato
- `IMPORTANT_DATES_SOURCE=local|merge|calendar`. Sin valor, equivale a `local`: solo las fechas existentes en el repositorio y ninguna solicitud de red.
- `IMPORTANT_DATES_ICS_URL` se lee únicamente en el servidor o build. Solo aceptar una dirección iCal pública de un calendario editorial, HTTPS, host calendar.google.com y ruta Google Calendar pública `/calendar/ical/.../public/basic.ics`; rechazar enlaces privados y redirecciones. No usar una agenda personal, OAuth ni enlaces secretos de Google.
- `merge`: fechas locales + eventos públicos del feed. Si título normalizado y día civil en Santiago coinciden, conservar la ficha local. No colapsar dos ocurrencias de Google a horas distintas si no coinciden con una ficha local.
- `calendar`: mostrar solo el calendario si la lectura es válida, incluso si viene vacío. Un feed inaccesible o inválido, o configuración incompleta, debe usar las fechas locales, nunca romper la portada. Reportar un diagnóstico sin URL ni contenido.
- La fuente local conserva el comportamiento actual, incluida su forma de mostrar fechas. En modos con un feed válido, destacar el primer evento vigente y no mostrar eventos vencidos importados. No cambiar por este trabajo la ficha editorial de Regalo Eterno.
- Usar el flujo de compilación existente: editar el calendario se verá con la siguiente compilación exitosa. Sin nueva automatización, ni cliente, ni despliegue en este cambio.

## Formato y límites
Google entrega iCal en solo lectura. El formato iCalendar 2.0 está definido en RFC 5545: VCALENDAR y componentes VEVENT. Usar un parser mantenido y comprobado con el runtime del repo. Respetar líneas plegadas, texto escapado y UTF-8, `DTSTART`, `DTEND`, `VALUE=DATE`, UTC y `TZID`, y las recurrencias habituales de Google `RRULE`, `EXDATE` y excepciones `RECURRENCE-ID` (incluidos cancelados), en una ventana de 90 días. Las fechas de día completo son fechas civiles, no medianoche UTC; el fin de día completo es exclusivo. Presentación en español de Chile y hora America/Santiago. Excluir eventos privados, confidenciales, cancelados y sin título. Tratar descripción y recinto como texto, nunca HTML activo; no copiar asistentes, notas internas ni organizador. Limitar tamaño, tiempo de descarga y expansión de recurrencias.

## Criterios de aceptación / TDD Chicago
1. ROJO: pruebas del comportamiento observable de la nueva fuente, fallan por falta de la función y luego por comportamiento, no por la red ni por un entorno externo.
2. VERDE: integrar el mínimo. Fixtures iCal sintéticas con evento UTC y Santiago, día completo, escape/plegado, excluidos, serie y excepciones movida y cancelada. Probar deduplicación, orden, hora de corte, feed vacío, configuración ausente, HTTP no válido y datos inválidos.
3. Pruebas sociables: parser, normalizador y selector reales, reloj fijo como dato. Para HTTP usar servidor de prueba real de loopback cuando el entorno lo permita o un doble en el transporte solamente; no sustituir los objetos bajo prueba.
4. REFACTOR: separar transporte, normalización y política de composición sin cambiar comportamiento. Volver a ejecutar toda la suite unitaria existente y nueva. Compilar con un fixture sin usar credenciales reales y comprobar las tarjetas generadas.
5. No hacer push, abrir PR, cambiar el sitio público ni activar un calendario real hasta que se indique. La aceptación con instancia real necesita el enlace público de un calendario editorial autorizado.

## Referencias
- Google Calendar: https://support.google.com/calendar/answer/37648
- RFC 5545: https://www.rfc-editor.org/rfc/rfc5545

## Caso de aceptación: tarjetas de varios días
- Un VEVENT de día completo y varios días genera una sola tarjeta. Mostrar el rango de inicio a último día, no desdoblarlo.
- Interpretar DTEND como límite exclusivo del calendario: 13–18 de enero en el iCal se muestra como 13 al 17 de enero de 2027; el evento sigue visible hasta el final del 17 en Santiago.
- Un solo día no muestra rango. Si cambia el mes o año entre ambos extremos, mostrar las dos fechas completas.
