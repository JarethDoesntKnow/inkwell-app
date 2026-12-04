# Inkwell

A desktop screenwriting and preproduction app with a keyboard-first workspace. You can also run it on your own server.

**This whole project was vibe-coded with AI coding agents.** It's open source under the [MIT License](LICENSE).

## Download and install

Get the Linux installer from [GitHub Releases](https://github.com/JarethDoesntKnow/inkwell-app/releases).

- On Debian or Ubuntu, download the `.deb`, open it with your software installer, and then open Inkwell from the apps menu.
- On other Linux distributions, download the AppImage. In your file manager, open its Properties, allow it to run as a program, then double-click it.

Your projects are saved on your computer and writing works offline. The installer includes Node.js.

## Updates

When you open Inkwell, it checks GitHub for a newer version at most once a day. The check sends no account or project information. If there's an update, Inkwell shows a notice with a download link. Inkwell never downloads or installs updates on its own.

To turn off these checks, uncheck **Check for updates automatically** in the **Updates** menu. You can still use **Check for updates now** whenever you like.

If you're on 0.1.0 or 0.1.1, download and install 0.1.2 from GitHub Releases once to get update notices.

## Security

The desktop app runs only on your computer. It listens on `127.0.0.1` and opens your workspace without asking you to sign up.

Use [GitHub private vulnerability reporting](https://github.com/JarethDoesntKnow/inkwell-app/security/advisories/new) to report a vulnerability. The form is available once the repository is public and private reporting is enabled.

## What you can do

- Industry-standard screenplay formatting (12pt Courier Prime, standard margins), smart Tab/Enter, autocomplete
- One pagination engine for the editor's page view, print preview and PDF, so page breaks always match
- Real-time co-writing with presence, roles, comments, chat, line locks and offline editing
- Production tools: locked pages and A-pages, locked scene numbers and A-scenes, coloured revisions, breakdown sheets
- Import/export: Fountain, Final Draft (.fdx), PDF, DOCX, RTF, HTML, TXT, JSON, CSV, Celtx (import), PDF (import)
- One process, SQLite, local disk. No paid services; every integration is optional and self-hostable.

See [docs/FEATURES.md](docs/FEATURES.md) for the full checklist and status of every feature.

---

## Run from source

Requirements: Node.js 24 and npm.

```bash
npm install
npm run build        # builds the web app and bundles the server
npm start            # http://localhost:8787
```

Open the URL and complete **first-run setup** (this creates the administrator account and chooses whether anyone can sign up).

### Development

```bash
npm run dev          # API server with reload on :8787 and Vite on http://localhost:5173
npm test             # unit + golden-file tests (Vitest)
npm run test:e2e     # end-to-end tests (Playwright; run `npm run build` first)
```

### Docker

```bash
docker compose up -d     # http://localhost:8787, data in the "inkwell-data" volume
```

The `Dockerfile` builds a production image. `docker-compose.yml` lists every option and includes commented-out
companion services (LibreTranslate, Kokoro TTS).

For a public internet deployment with HTTPS, persistent storage and private first-run
setup, follow [the Oracle Cloud deployment guide](docs/DEPLOYMENT.md). It uses
`compose.production.yml` and Caddy; the local Docker command above remains available.

### Windows hosting

To host the web app on a Windows computer with a free public HTTPS link, see
[Hosting Inkwell on Windows](docs/WINDOWS-HOSTING.md).

### Build the desktop app

Build on the operating system and CPU architecture you want to package:

```bash
npm ci
npm ci --prefix desktop
npm --prefix desktop run package
```

Installers are written to `desktop/dist/`. The desktop app bundles the editor and its local server and keeps the database in the operating system's `inkwell-desktop` application data folder.

---

## Configuration

All settings are environment variables. Integrations can also be changed by an administrator at runtime
in **Settings → Server** (stored in SQLite; the UI overrides the environment).

| Variable | Default | Purpose |
|---|---|---|
| `PORT` / `HOST` | `8787` / `0.0.0.0` | Listen address |
| `DATA_DIR` | `./data` | SQLite database, backups and other files |
| `PUBLIC_URL` | – | Public origin (used in links) |
| `SECURE_COOKIES` | `0` | Set to `1` behind HTTPS |
| `SESSION_DAYS` | `30` | Session lifetime |
| `REGISTRATION` | `open` | `open`, `invite` (invite link required) or `closed` (admins create users) |

### ReadAloud (text-to-speech)

ReadAloud works out of the box with the browser's **Web Speech API**. For better voices, point Inkwell at a
self-hosted TTS server:

| Variable | Example |
|---|---|
| `TTS_KIND` | `openai` (any OpenAI-compatible `/v1/audio/speech`, e.g. Kokoro-FastAPI, openedai-speech) or `piper` (Piper HTTP server) |
| `TTS_URL` | `http://localhost:8880` |
| `TTS_MODEL` | `kokoro` |
| `TTS_VOICES` | `af_heart,am_adam,bf_emma` (offered in the voice picker) |
| `TTS_API_KEY` | optional |

If the server is unreachable, ReadAloud falls back to browser voices automatically.

### AutoTranslate

| Variable | Example |
|---|---|
| `TRANSLATE_KIND` | `libretranslate` or `openai` (OpenAI-compatible chat endpoint: llama.cpp, Ollama, vLLM…) |
| `TRANSLATE_URL` | `http://localhost:5000` or `http://localhost:11434/v1` |
| `TRANSLATE_MODEL` | model name for `openai` |
| `TRANSLATE_API_KEY` | optional |

Without a server the Translate dialog explains how to configure one. Translation creates a new script and
keeps element types, character names, dual dialogue and structure; INT./EXT., times of day and common
transitions use the target language's conventions.

### Voice & video calls

| Variable | Example |
|---|---|
| `VIDEO_KIND` | `jitsi`, `livekit` or `url` |
| `VIDEO_URL` | `https://meet.example.com` (for `url`: a template such as `https://meet.example.com/{room}`) |

Each project gets its own room, embedded in the right sidebar (Call tab). When unset, the Call tab says so
and points admins to the setting.

### Backups

Scheduled backups write a zip of every project (Fountain, FDX, JSON, breakdown CSVs, notes, mind maps,
comments, chat and raw Yjs state) to a server directory, and optionally upload it:

| Variable | Default / example |
|---|---|
| `BACKUP_ENABLED` | `1` |
| `BACKUP_DIR` | `$DATA_DIR/backups` |
| `BACKUP_INTERVAL_HOURS` | `24` |
| `BACKUP_KEEP` | `14` |
| `BACKUP_WEBDAV_URL`, `_USER`, `_PASS` | WebDAV folder (Nextcloud, ownCloud…) |
| `BACKUP_S3_ENDPOINT`, `_BUCKET`, `_REGION`, `_ACCESS_KEY`, `_SECRET_KEY`, `_PREFIX` | any S3-compatible store (MinIO, Garage, B2, R2…) |

Admins can run a backup immediately and download past backups in Settings → Server. Every user can download
an export of their whole account in Settings → Account. Separately, every browser keeps **local backups** of
open documents (Local backups view), which also work offline.

---

## Using Inkwell

Use **Import** in the file sidebar to open an existing file. To download PDF, Fountain,
FDX, DOCX, or another supported format, open the document and click **Export** beside
its tabs. The export dialog also opens print preview. Hover an icon or focus it with
Tab for its hint; Escape dismisses the hint.

- **Ctrl/⌘ P**: command palette (every action) · **Ctrl/⌘ O**: quick switcher (documents, projects, scenes) · **Ctrl/⌘ /**: shortcuts
- **Tab / Enter** cycle element types the way screenwriters expect; **Ctrl/⌘ Alt 1–9** pick a type directly.
- Typing `INT.` or `EXT.` turns a line into a scene heading; `(` on an empty dialogue line makes a parenthetical;
  a short all-caps action line followed by Enter becomes a character cue.
- Drag tabs onto a tab bar to move them, or onto the edge of a pane to split it. Open cards beside the script
  with the grid icon in the tab bar.
- Hotkeys, theme (dark/light/system), accent colour and a custom CSS snippet are in Settings.

---

## Architecture

```
packages/shared   Screenplay model, formats/templates, pagination engine, importers/exporters,
                  reports (stats, breakdown, format/tense checks), ProseMirror schema, Yjs helpers
apps/server       Hono HTTP API + Hocuspocus (Yjs) WebSocket server, SQLite (better-sqlite3)
apps/web          Vite + React app: ProseMirror editor bound to Yjs, Obsidian-style workspace, PWA
e2e               Playwright end-to-end tests

Pre-production modules (breakdown, sharing, and the ones to come) each keep their code together:
packages/shared/src/production/   pure logic and the module's data in the project document
apps/server/src/modules/<name>/   routes, tables and share kinds, registered in modules/index.ts
apps/web/src/modules/<name>/      views and hooks
desktop           Electron app and installer packaging
```

**Document model.** Each screenplay is a Yjs document. The `prosemirror` XmlFragment holds the script (one
`line` node per element, with the element type as an attribute so custom line types need no schema change;
`columns` nodes hold dual dialogue, A/V rows and multi-column rows). A `meta` map holds the template, format
overrides, title page, language, locks, revision drafts and tags. Cards, canvas geometry and pins live in the
same document. Comments (`comments:<doc>`), project chat (`chat:<project>`) and the characters/locations/
elements database (`project:<project>`) are separate Yjs documents so that commenters can comment without
being able to edit the script.

**Pagination.** `packages/shared/src/paginate.ts` is the single source of truth for line wrapping and page
breaks (keep rules, (MORE)/(CONT'D), dual dialogue, locked pages with A-pages, scene numbering). The editor
renders its output as decorations; the print preview and the PDF exporter render exactly the same pages.

**Collaboration and offline.** The browser keeps every opened document in IndexedDB (y-indexeddb) and syncs
through Hocuspocus. Edits made offline merge when the connection returns. The service worker caches the app,
fonts and dictionaries.

**History.** Every Yjs update is appended to SQLite with its author and time (with periodic checkpoints), so
any point in time can be previewed, compared or restored. Named drafts are stored snapshots.

**Permissions.** Roles are owner, editor, commenter and viewer. Read-only access is enforced by the server
per Yjs document. Revision decisions (accept/reject) run on the server and require revision-admin permission.
Project passwords are checked for both the API and WebSocket connections.

### Why ProseMirror directly instead of TipTap

The brief suggests TipTap/ProseMirror. Inkwell uses ProseMirror and y-prosemirror directly, so a single
schema module (`packages/shared/src/pm.ts`) is shared by the browser editor and the server. The server reads
and writes the same Yjs documents for exports, reports, history restore, translation and revision decisions.
Every editing behaviour (element cycling, pagination decorations, revision tracking, locks) is a custom
plugin, so TipTap's extension layer would add a second schema definition without removing any code.

### Why @cantoo/pdf-lib

PDF export uses `@cantoo/pdf-lib`, a maintained fork of pdf-lib with the same API that adds AES-256
encryption, which PDF password protection needs. Courier Prime (SIL OFL) is bundled in
`packages/shared/fonts/` and embedded in every PDF.

## Call sheet weather

Call sheets work with manual weather on every instance. To enable forecast previews, set `CALL_SHEET_WEATHER_URL` to a trusted adapter endpoint, including one you host yourself. The server sends only `latitude`, `longitude`, `date` (YYYY-MM-DD), and `timezone` as GET query parameters. The adapter returns JSON with `forecastDate`, `timezone`, and `summary`. Optional fields are `observedAt` (ISO UTC timestamp), `lowC`, `highC`, `precipProbability` (0–1), and `windKph`.

Set `CALL_SHEET_WEATHER_ATTRIBUTION` to the provider’s required credit and `CALL_SHEET_WEATHER_RETENTION_MS` to its allowed cache retention. The default retention is 24 hours, with forecasts fresh for up to one hour. Set `CALL_SHEET_WEATHER_SECRET` if the adapter expects a bearer token. Increment `CALL_SHEET_WEATHER_VERSION` when the adapter configuration changes. Set these values in the server environment.

## Licence notes

Courier Prime is © The Courier Prime Project Authors, licensed under the SIL Open Font License
(`packages/shared/fonts/OFL.txt`). Spellcheck dictionaries come from the `dictionary-*` npm packages (see their
licences). Icons are from Lucide (ISC).

## Contributing

Bug reports and pull requests are welcome. Include your Inkwell version, operating system, and the steps that reproduce the issue. Use a sample script you can share publicly. For security issues, use GitHub's private vulnerability reporting.
