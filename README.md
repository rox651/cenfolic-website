# Astro Starter Kit: Minimal

```sh
bun create astro@latest -- --template minimal
```

> 🧑‍🚀 **Seasoned astronaut?** Delete this file. Have fun!

## 🚀 Project Structure

Inside of your Astro project, you'll see the following folders and files:

```text
/
├── public/
├── src/
│   └── pages/
│       └── index.astro
└── package.json
```

Astro looks for `.astro` or `.md` files in the `src/pages/` directory. Each page is exposed as a route based on its file name.

There's nothing special about `src/components/`, but that's where we like to put any Astro/React/Vue/Svelte/Preact components.

Any static assets, like images, can be placed in the `public/` directory.

## 🧞 Commands

All commands are run from the root of the project, from a terminal:

| Command                   | Action                                           |
| :------------------------ | :----------------------------------------------- |
| `bun install`             | Installs dependencies                            |
| `bun dev`             | Starts local dev server at `localhost:4321`      |
| `bun build`           | Build your production site to `./dist/`          |
| `bun preview`         | Preview your build locally, before deploying     |
| `bun astro ...`       | Run CLI commands like `astro add`, `astro check` |
| `bun astro -- --help` | Get help using the Astro CLI                     |

## 👀 Want to learn more?

Feel free to check [our documentation](https://docs.astro.build) or jump into our [Discord server](https://astro.build/chat).

## Fechas importantes y Google Calendar

Sin configurar nada, el sitio usa las fechas locales del repositorio. Para usar un calendario editorial dedicado, en Google Calendar habilita el acceso público **solo para ese calendario**, con permiso para ver detalles, y copia «Dirección pública en formato iCal» desde Integrar calendario. No uses «Dirección secreta». Todo evento publicado en ese calendario debe estar listo para la web.

En GitHub Actions, configura las variables de repositorio:
- `IMPORTANT_DATES_SOURCE`: `local` (por defecto), `merge` (locales próximas + calendario) o `calendar` (solo calendario si responde, respaldo local si falla).
- `IMPORTANT_DATES_ICS_URL`: dirección iCal pública de Google. No se incluye en el HTML.

El sitio es estático: los cambios aparecen en la siguiente compilación y despliegue. El cambio no agrega una programación ni dispara despliegues por sí solo. La importación revisa los próximos 90 días y muestra horarios de Chile continental. Ejecuta `npm test` para correr las pruebas del calendario y la suite de voz. Consulta [la especificación](docs/specs/fechas-importantes-ical/spec.md).

Para inspeccionar el feed sin abrir la portada, usa Node 22 o posterior:

```bash
node scripts/list-calendar-events.mjs
```

El comando lee solo `IMPORTANT_DATES_ICS_URL` del entorno o del `.env` de la raíz y devuelve JSON: eventos que Google exporta y tarjetas que generaría la web en los próximos 90 días. En `eventos`, el fin de un evento de día completo es exclusivo; `tarjetasProximos90Dias` muestra la última fecha incluida. No muestra la URL ni modifica el calendario.
