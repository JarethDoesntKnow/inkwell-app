# Feature checklist

Status: **Done** = implemented and exercised in tests or in the browser; **Partial** = works with the noted limits.

## Writing and formatting

| Feature | Status | Where / notes |
|---|---|---|
| Industry-standard format: 12pt Courier, standard margins and widths | Done | Courier Prime, 10 cpi, 6 lpi; element geometry in `shared/src/format.ts` |
| Smart Tab/Enter element cycling | Done | Enter → next element; Enter on empty line changes type; Tab cycles; Tab at end of dialogue adds a parenthetical |
| Autocomplete: character names, scene headings, INT./EXT., times of day | Done | Also extensions (V.O., O.S.…), transitions, locations from the database |
| Dual dialogue | Done | Ctrl/⌘ D; kept together across page breaks |
| (CONT'D) on consecutive speeches | Done | Automatic, localised |
| (MORE)/(CONT'D) across pages | Done | Breaks only at sentence boundaries, ≥2 lines each side |
| No orphaned headings or parentheticals | Done | Keep rules, invariant-tested over sweeps |
| Templates: feature, multi-cam, single-cam, stage play, A/V two-column, multi-column | Done | New project / Document format |
| Custom formats: per-element margins, caps, spacing, custom line types | Done | Document format dialog |
| Draggable margin ruler (Shift = all lines of that type) | Done | Above the page |
| Title page editor | Done | File → Edit title page |
| Scene numbering and scene-number locking | Done | Production → Lock scene numbers |
| Find and replace | Done | Ctrl/⌘ F / H, case, whole word, regex |
| Spellcheck | Done | Hunspell (en, es, fr, de, it, pt) in a worker; skips character names; personal dictionary; or browser checker |
| Keyboard shortcuts and help panel | Done | Ctrl/⌘ / |
| Typewriter mode, focus/distraction-free mode | Done | View commands |
| Document language | Done | Affects spellcheck, autocomplete, CONT'D/MORE/OMITTED |

## Pagination and production

| Feature | Status | Notes |
|---|---|---|
| Deterministic page view, page count, screen-time estimate | Done | Same engine for editor, preview and PDF |
| Locked pages with A-pages (12A, 12B) | Done | Production → Lock pages |
| Locked scene numbers with A-scenes; Omit Scene → OMITTED | Done | Issued numbers never change; inserts before an existing A-scene get prefix numbers (A2A) |
| Coloured revisions in the standard sequence, margin asterisks, revision headers | Done | White, Blue, Pink, Yellow, Green, Goldenrod, Buff, Salmon, Cherry, Double…. Every edit is tracked: typing, deleting, replace all, cut, paste, deleting across lines, splitting and adding lines, element-type changes, and heading/scene edits from Cards and the outline. Joining two lines of original words is refused in a revision (delete the words instead). A randomised test checks that Reject all restores the original in the editor and on the server |
| Accept/reject revisions, show-deleted toggle, revision-admin permission | Done | Per draft or all; asks first and is one undo step; the server checks the permission at the moment of deciding, and changes reach open sessions live |
| PDF watermarks (per recipient) and password protection | Done | One PDF per recipient (zip); AES-256 |

## Import and export

| Format | Import | Export |
|---|---|---|
| Fountain | Done | Done |
| Final Draft .fdx (dual dialogue, title page, revisions, scene numbers, custom types) | Done | Done |
| PDF | Partial (best effort, text-based PDFs: element types from indentation, centred text, lyrics, dual dialogue, title page incl. contact and draft date) | Done (Courier Prime embedded) |
| DOCX | Done (styles or indentation) | Done |
| RTF | Done | Done |
| HTML | Done | Done |
| Plain text | Done | Done (exact paginated layout) |
| JSON | Done (lossless) | Done |
| CSV scene list | – | Done |
| Celtx | Partial (classic `.celtx` archives / HTML) | – |
| Golden-file tests for every format | Done | `packages/shared/test/golden/` |

## Outlining

| Feature | Status | Notes |
|---|---|---|
| Index cards with synopsis and colour; drag to reorder the script | Done | Document-level undo/redo also works with the editor closed; long card grids scroll independently |
| Free-form canvas (any position/size) | Done | Canvas view, plus free note cards |
| Acts/sequences and a collapsible outline tree | Done | Outline panel |
| Mind map on a node canvas | Done | Mind map documents |
| Pins/bookmarks | Done | Ctrl/⌘ Alt B |
| Writing goals: daily page/word targets, streaks, progress | Done | Goals dialog |

## Tagging and filters

| Feature | Status | Notes |
|---|---|---|
| Tagger: tag words/phrases/lines with colours, filter by tag | Done | Tags sidebar, "tag every occurrence" |
| Filters: dialogue of characters, non-dialogue, character scenes, shots, hide shots, hide notes, by line type | Done | Filter commands |
| Production breakdown (beyond the brief) | Done | Per-scene breakdown sheets, elements list with status/source, CSV and printable sheets |

## Pre-production suite

Built module by module on the script. Every module reads the same entities (characters, locations, elements) from the project document and links to scenes by the id of the scene heading, so links survive edits, moves and renumbering.

| Module | Status | Notes |
|---|---|---|
| Script breakdown | Done | Breakdown mode (command palette, or "Tag in script"): select words in the script and click a category (cast, extras, stunts, vehicles, props, wardrobe, makeup, set dressing, SFX, VFX, sound, music, animals, equipment, greenery, locations, misc.). One sheet per scene with elements added by hand and notes; elements list with status, source and department; CSV and printable sheets (scenes that are omitted or cut in a revision are left out of exports and element counts, but keep their sheets). Inkwell JSON and Final Draft exports carry hand-added elements, sheet notes and element records, and importing the file restores them |
| Linked entities and backlinks | Done | Tagged cast become character records, tagged locations become location records, everything else an element record. Each has a page listing every scene that links to it; the Links sidebar shows the links of the scene under the caret; elements are nodes in the graph view. Renaming an element renames its tags and sheets |
| Script changes are flagged | Done | Editing, renumbering, omitting or deleting a scene flags its breakdown sheet with what changed, until someone marks it reviewed. A deleted scene's hand-made breakdown is kept and can be moved to another scene |
| View-only share links | Done | A link to one resource (so far: a script's breakdown sheets) opens without an account and shows nothing else; links can expire and be turned off |
| Shot list, storyboard, schedule, call sheets, contacts, mood boards | Planned | Next modules, in that order |

## Reports and analysis

| Feature | Status |
|---|---|
| Statistics: pages, words, line types, dialogue share, gender analysis, scene lengths | Done |
| Locations & scenes breakdown | Done |
| PDF with notes | Done |
| Format checker (with quick fixes) | Done | Results show their source passage and open the matching script line, including from a closed editor. Dialogue context is checked separately per column; notes do not break cues. |
| Present-progressive tense check | Done |
| Script-shortening suggestions | Done |

## Collaboration

| Feature | Status | Notes |
|---|---|---|
| Real-time co-editing with presence cursors, names and colours | Done | E2E-tested with two browsers |
| Roles: owner, editor, commenter, read-only | Done | Enforced on the server per Yjs document |
| Invite by link or user | Done | |
| Per-project password | Done | |
| Lock lines or scenes | Done | |
| Inline comment threads, resolve, mentions | Done | |
| Project chat | Done | |
| Voice/video calls (Jitsi/LiveKit URL), degrades when unset | Done | |
| Notifications | Done | Mentions, replies, shares, invites; live via SSE; optional desktop notifications |

## History

| Feature | Status |
|---|---|
| Infinite history: timeline of every session (paged, no cap), scrub to any single edit, preview as printed pages, restore, compare any two single edits | Done |
| Per-line "revert to previous draft" | Done |
| Named drafts/snapshots | Done |

## Audio and translation

| Feature | Status | Notes |
|---|---|---|
| ReadAloud with per-character voices (age/gender presets), play from cursor, highlighting | Done | Web Speech API; optional Kokoro/Piper/OpenAI-compatible server |
| AutoTranslate keeping structure | Done | LibreTranslate or OpenAI-compatible local LLM; needs a configured server |

## Projects and data

| Feature | Status | Notes |
|---|---|---|
| Unlimited projects, folders, multiple documents | Done | |
| Characters & locations database with notes | Done | Automatically adds completed script cues and locations by default, with a project opt-out and removal suppression. Character records include Actor. Also a props/elements database |
| Autosave | Done | Every keystroke syncs; IndexedDB locally |
| Local backups view | Done | |
| Scheduled backups to a directory, WebDAV, S3 | Done | |
| Offline editing with sync on reconnect | Done | E2E-tested |
| Installable PWA | Done | |
| Desktop app | Done | Local profile and installable Electron packages for Windows, macOS and Linux |
| Responsive mobile layout | Done | Bottom ribbon, overlay sidebars, fit-to-width pages |

## Admin and auth

| Feature | Status |
|---|---|
| Accounts, first-run admin setup | Done |
| User management | Done |
| Classroom/team groups | Done |
| Export of an entire account | Done |

## Obsidian-style UI

| Feature | Status |
|---|---|
| Ribbon, collapsible left sidebar (files, search, characters/locations, tags) | Done |
| Tabs, split panes, drag-to-rearrange | Done |
| Collapsible right sidebar (outline, comments, revisions, stats, history, chat, pins, checks, call) | Done |
| Status bar (page, scene, words, revision colour, sync, collaborators) | Done |
| Command palette (Ctrl/⌘ P) and quick switcher (Ctrl/⌘ O) | Done |
| Settings with categories, editable hotkeys, themes, accent colour, CSS snippet | Done |
| Graph view of characters, scenes and locations | Done | Live force layout, draggable/pinnable nodes, pan and cursor-centered zoom, scene/record navigation, global/local depth, notes and wikilinks, tags, search, color groups, display and force controls |
| `[[wikilinks]]` between notes, scenes and characters; markdown notes | Done |
| Keyboard-first, reduced motion, WCAG AA contrast | Done (tokens chosen for ≥4.5:1 text contrast) |
