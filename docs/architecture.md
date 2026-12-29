# Architecture

The suite is one DSH bundle with two halves that share no runtime code. The
checkout keeps both halves in `src/`; `npm run build` bundles them into the
gitignored `lib/index.js` (Host ESM) and `lib/client.js` (browser entry: ESM
source plus `src/browser/` modules, bundled to a classic script), which are the
entries the published package exports. `src/shared/routes.ts` owns the 17 API paths and `src/shared/protocol.ts` owns the
settings enums/defaults, re-exported by the Host modules and imported by the
browser half.
Browser-side pure models live under
`src/browser/` and are imported by the entry (for example the update-prompt
model and its stable-version math, the sidebar-width decisions and cache
document, the composer-gallery index/wheel model, the Running & recent
pending-interaction/activity, stats/pin/row-menu derivation, or the annotation
settings/sanitizer/format/geometry/identity/record-store/reducer/serializer/anchor/
resolution/surface helpers):

```
src/index.ts            Host entry (Node)
├─ host/document-store.ts               shared durable-document module
├─ host/context.ts                      minimal structural Host context
├─ host/errors.ts                       unknown-thrown-value helpers
├─ features/session-artifacts/host.ts   GET  /api/session-artifacts.list
│                                        GET|HEAD /api/session-artifacts.raw
│                                        GET|HEAD /api/session-artifacts.attachment
│                                        GET  /api/session-artifacts.preview
├─ features/dynamic-workspaces/host.ts   POST /api/power-suite.session-attach
├─ features/workspace-presets/host.ts   GET  /api/workspace-presets.get
│                                        POST /api/workspace-presets.set
├─ features/prompt-history/host.ts      GET  /api/prompt-history.list
│                                        GET  /api/prompt-history.search
├─ features/interrupted-sessions/host.ts GET  /api/power-suite.interrupted
│                                        GET  /api/power-suite.interrupted-events (SSE)
│                                        POST /api/power-suite.continue
├─ features/settings/host.ts            GET/POST /api/power-suite.settings
├─ features/read-acks/host.ts           GET/POST /api/power-suite.read-acks
├─ features/session-pins/host.ts        GET/POST /api/power-suite.session-pins
├─ features/sidebar-width/host.ts       GET/POST /api/power-suite.sidebar-width
├─ features/session-activity/host.ts    Session projection `powerSuiteActivity` (last-activity state)
├─ features/update-check/host.ts        GET  /api/power-suite.update
└─ ctx.effect(...)                       every registration lives with the plugin

src/client.js           Browser entry (DSH module loader)
├─ Artifacts panel (Files-pane in-place overlay: generated + provided rows, thumbnails, source filter)
├─ Workspace preset context-menu submenu
├─ Composer prompt-history keys + turn-rail history rail + cross-Session search
├─ Draft attachment memory seat (invisible)
├─ Composer image gallery (continuous N/M viewer for ≥2 pasted composer screenshots)
├─ Dynamic Workspaces buckets + running & recent card (pin, row menu via the native shared popup, pending-interaction flags)
├─ Sidebar width persistence (Host-synced width; synchronous atmosphere repaint on resize)
├─ Interrupted-session rail badge + Continue seat + composer play icon
├─ UI element annotation mode (launcher, right rail, floating-surface picking, marks/detail card, note popover, composer reference chips, batch collection)
├─ Plugins-page settings section
├─ Update notice (bottom-right `shell.overlay` card: npm `latest` + tag-pinned Highlights)
└─ Shared hover Quick Look for generated/provided Artifacts rows and native Workspace file rows
```

## Host half

`src/index.ts` exports the stable Loader name (`power-suite`) and the union of
Host services the features may use. Each feature exports an `install<Feature>`
function; the entry calls them inside `apply`. All routes, events, and caches
are registered through `ctx.effect`, so unloading the plugin removes them.

Routes are registered with `ctx.connection.fetch.register`, which puts them
behind the same browser authentication and Host/Origin fence as the rest of the
GUI. JSON responses are `no-store`.

The five simple durable stores (settings, read acknowledgements, session pins,
sidebar width, workspace presets) share `src/host/document-store.ts`. That module
owns the mechanism — lazy single-flight read, coded read-error policy, serialized
read-modify-write, an atomic 0600 temporary-sibling rename, and in-memory
publication only after the rename — while each store supplies only its document
policy (decode/encode/clone/change rule).

### Session artifacts

The list merges two folds of the Session log. Generated/delivered artifacts come
from successful `write`, `edit`, and `str_replace_editor` calls plus files
delivered with `present`; **user-provided attachments** come from the image and
file blocks of human `user/message` events (source kind `user` only), deduped by
attachment id with the newest occurrence winning and carrying a 1-based prompt
ordinal. Both kinds are sorted newest-first by event sequence and live sizes are
resolved through the filesystem; missing rows keep `missing: true` in the payload
and the panel hides them.

The workspace-file list, raw, and preview routes accept a `sessionId` (and an
optional `hostId`). When DSH's `workspaceFiles` service is mounted, those
reads use its `scopeOf()`, `stat()`, and `readBytes()` with the Session's
authorized `WorkspaceFileScope` and `WorkspaceLocation`; the list response
reports the selected `hostId` (`null` locally), and the browser carries the
same Session/host scope into raw URLs, `dsh-resource://file/…?host=`
addresses, Quick Look and relative Markdown images. A request with no
`sessionId` keeps the legacy local `ctx.fs` path; a `hostId` without the
`workspaceFiles` service is refused instead of read locally. Recorded paths
are classified explicitly with the POSIX and Windows parsers (including drive,
UNC, and literal-backslash POSIX names) rather than the Host process OS; a
leading `//` follows the Windows UNC convention, and native `dsh-resource://`
addresses normalize literal backslashes. The list treats only per-file
not-found/not-regular failures as missing rows and
propagates host authorization/unavailability failures. The raw route serves
bytes (64 MiB cap) and the preview route
returns a hover descriptor plus a bounded 16 KiB text window. The separate
`GET|HEAD /api/session-artifacts.attachment` route serves provided attachments
from the durable attachment store: images through the verified image read (stored
media type/dimensions/byte size are re-checked), generic files through the
verified file read with a magic-byte sniff, all with the same no-store,
`nosniff`, and sandbox-CSP headers as the raw route and with typed
400/404/413/499/503 failures. A composition without the attachment service omits
provided rows. The browser renders a 40 px lazy thumbnail for every image
artifact and a custom All/Generated/Provided dropdown filter in the panel header
(right of the count, immediately left of Refresh) that works purely client-side
over the loaded list: a `filter-line` trigger with the option label/count and a
rotating caret, a themed right-aligned `menu`/`menuitemradio` popup with counts
and a check on the selected option, focus moved to the selected option on open,
outside-press/Escape dismissal with focus returned to the trigger, and an
All reset on Session change.

Each row's actions are Open, Download, Copy content, and Copy link. Copy content
classifies the artifact by media type and extension into **text** (text mime
types, JSON/XML/YAML/JavaScript application types, and common
markdown/text/code/config extensions), **image**, or **none** (no button). Text
is fetched through the row's inline URL — the raw route for workspace files, the
verified attachment route for provided files — and copied verbatim with the
existing clipboard helper (async Clipboard API, legacy `execCommand` fallback).
Images are fetched the same way and follow a three-step chain: a PNG
`ClipboardItem` write when the async clipboard exists (secure context), with
non-PNG images converted through `createImageBitmap` + canvas; on an insecure
origin a hidden `<img>` is selected and the legacy `execCommand('copy')` runs
inside the click gesture, putting HTML-with-image on the clipboard (rich editors
paste the picture, plain-text targets may receive nothing/alt); only then does
it copy the inline image URL as text. Failures leave no acknowledgement; a
successful copy shows the row's check state for 1.6 s.

### Dynamic Workspaces

`POST /api/power-suite.session-attach` is an authenticated JSON route with a
64 KiB byte cap (`415` for other media types, `413` above the cap). It requires
non-empty `sessionId` and `workspaceId`, resolves the Workspace through
`ctx.workspaceRegistry.get()`, verifies the Session exists through
`ctx.sessionQuery.readSession()` before calling the Workspace's public
`Workspace.attachSession()` method. Unknown Workspaces or Sessions answer `404`,
an already-owned Session (`WORKSPACE_SESSION_OWNED`) answers `409`, an
unavailable attach method `503`; other failures report `attach-failed`. The
browser uses this route after creating a same-folder Dynamic Workspaces row
Session with `sessions.create({ cwd, agentPreset? })` (calling it as a service
method), because DSH 0.4's client normalization drops `cwd` when `workspaceId`
is also present. The browser retries an attach once; a final failure still opens
the same-folder Session and notifies the user that it could not be attached.

### Read acknowledgements

A durable Host document (`$DSH_HOME/dsh-power-suite/read-acks.json`, schema
version 1, `{ acked: { sessionId: acknowledgedUpdatedAt } }`) is shared by every
browser/profile using that `$DSH_HOME`; the browser `localStorage` ack cache is
per origin. The store sanitizes ids (≤200 chars) and finite positive
baselines, merges per id with `Math.max` (monotonic, no removal verb), caps the
document at 1000 entries (oldest baselines drop), and writes atomically
(temporary sibling + rename, `0600`, serialized chain). `load()` is
**single-flight**: one promise serves concurrent callers, and if a stale load
would publish after a newer `record()`, publication forward-merges
(`mergeAcked(state, parsed)`) instead of clobbering the newer state. `record()`
awaits that same load inside the serialized write chain, `get()` returns the
current state, and a non-ENOENT read failure resets the cached promise and throws
typed `READ_ACKS_READ_FAILED` so a later call can retry after the disk recovers. One authenticated route
serves it: `GET /api/power-suite.read-acks` → `{ acked }`;
`POST /api/power-suite.read-acks` with `application/json` (≤64 KiB of UTF-8
bytes) merges and returns the merged document (`415` non-JSON, `413` too large,
`400` malformed entries, a no-store `500 { code: "store-read-failed" }` when a
non-ENOENT read fails (GET or POST; the store never caches an empty result and
reports a read error instead of overwriting unreadable marks), and a no-store
`500 { code: "store-failed" }` when the document cannot be written); every
response is `no-store`. The browser keeps a
`localStorage` copy as a cache, syncs on mount/focus/visibility/30 s, migrates
the local marks with a POST on every mount (not once per upgrade), and pushes raised baselines with a 250 ms
debounce after an **8 s AbortController** timeout. Network, 5xx, **401/403/408/425**, and
429 failures stay queued and retry on the next sync cycle (one POST in flight);
other permanent non-retryable 4xx (400/413/415/404 etc.) drop **only that batch
immediately** so later acks still sync. Pushes are chunked to at most **200 entries / ~48 KiB**
per sequential POST (the local cache and the pending map are each capped at
1000; pending entries dropped by the cap remain in the local map and re-migrate
later), so a large cache cannot pin the Host's 64 KiB cap. The sync uses a
`try/finally` that always clears the in-flight flag. The browser `localStorage`
cache is per origin; the Host documents
live under `$DSH_HOME/dsh-power-suite`, so **multiple DSH profiles sharing one
home share them** — `--profile` is only a config layer under
`$DSH_HOME/profiles/<name>`. Profile isolation is not provided. The read-acks
store has **no read-merge across writers**: each writer persists its own
in-memory maxima, so concurrent profiles/HMR generations can overwrite each
other's baselines. Read state is derived at render
(`baseline >= activity - 1000 ms`); there is no running-based clearing. The
read-error behavior is covered by unit/`chmod` tests only — it was not
live-forced against a real unreadable file, and the client's 401/403 retry
classification has no node test (browser-bundle code).

### Session pins

A durable Host document (`$DSH_HOME/dsh-power-suite/session-pins.json`, schema
version 1, `{ version, rev, pinned }`) holds the pinned main-Session ids of the
Running & recent card, so every browser/profile using that `$DSH_HOME` — i.e.
every paired device — converges on one pinned set. Ids are sanitized (non-empty
strings ≤200 chars, deduped, insertion order preserved), the list is capped at
**500** (the oldest pin drops first), and operations are applied in arrival
order (**last write wins per Session**); pinning an already pinned id or
unpinning an absent one is a no-op, and `rev` bumps only on a real change. The
store writes atomically (temporary sibling + rename, `0600`), reads a
missing/empty/corrupt/version-mismatched document as empty, and its failures are
typed (`SESSION_PINS_READ_FAILED` for a non-ENOENT read). One authenticated route
pair serves it: `GET /api/power-suite.session-pins` → the document;
`POST /api/power-suite.session-pins` with `application/json` (≤64 KiB of UTF-8
bytes) and at most 200 `{op:"pin"|"unpin", id}` operations → the updated
document. Errors are no-store: `415` for a non-JSON content type, `413` above
the body cap, `400` for a malformed body, and `500 { code: "store-read-failed" }`
/ `500 { code: "store-failed" }` when the document cannot be read/written. The
browser keeps a versioned `localStorage` cache/queue (optimistic first paint and
offline/local-only use), GETs the document on mount/focus/visibility/every 30 s,
migrates cached pins on first contact and POSTs queued operations; a missing
route or transport failure degrades to local-only, never an error state.

### Sidebar width

The shell (`dsh-client-ui-layout`) keeps the left sidebar width in page memory
only, so the suite stores one scalar preference and serves it to every
browser/profile on the same `$DSH_HOME`. The Host document is
`$DSH_HOME/dsh-power-suite/sidebar-width.json`, schema version 1,
`{ version, sidebarWidth }`, with `sidebarWidth` an integer in the shell's
264–420 px clamp or `null` when unset; a missing, empty, malformed,
unknown-version, or out-of-range file reads as the unset document (an existing
but unreadable file is the typed `SIDEBAR_WIDTH_READ_FAILED` → `500`
`store-read-failed` path instead, and is never overwritten blindly). The store
loads single-flight (a non-ENOENT read failure resets the cached promise and
throws typed `SIDEBAR_WIDTH_READ_FAILED` so a later call retries) and writes
atomically (temporary sibling + rename, `0600`, serialized chain, value published
only after the rename). There is no rev/ops log — one scalar, last write wins.
One authenticated route pair serves it: `GET /api/power-suite.sidebar-width` →
`{ version: 1, sidebarWidth }`; `POST` with `application/json` (≤1024 UTF-8
bytes) and exactly one field `sidebarWidth` → the stored document (`415`
non-JSON, `413` too large, `400` malformed body or invalid field, `500`
`store-read-failed` / `500` `store-failed`), every response `no-store`. The
browser half keeps a per-origin `localStorage` cache
`power-suite.sidebar-width` (`{ version, sidebarWidth, pending }`, `pending` =
not yet confirmed by the Host), applies it as soon as the layout store seat is
attached (the attach is retried briefly), runs one
initial sync (POST when pending, otherwise GET; a `null` Host width is seeded
with the local value), debounces drag-store changes **300 ms** into a cache write
+ POST, and re-syncs on `focus`/`visibilitychange` and a **30 s** interval while
pending. A monotonically increasing local-write generation drops Host responses
that arrive after a newer drag/write, and every sync fetch carries an **8 s**
timeout, so a slow or stalled route cannot roll the live width back or wedge the
sync flags. On a wide viewport the collapsed `0` is never persisted or adopted,
and a `0 → positive` transition that is not a drag re-applies the persisted width
instead of the native 280 px; the shell's narrow-viewport rail/drawer states
change only a presentation override, never the preference. Remote widths are
adopted only while expanded and not dragging
(remembered otherwise), last write wins, and there is no merge UI. The feature
attaches to the layout plugin's shared store handle seated on its `root` slot
registration (`entry.store` → `create()` / `getSnapshot().layoutInfo.sidebar` /
`actions.setSidebar` / `subscribe`), retries the attach briefly, and stays inert
(reports `attached: false`) when the pinned
`@deepseek-ai/dsh-client-ui-layout@0.4.0-rc.1` seat shape is absent; it
contributes no slot, copy, or settings row. See
[sidebar-width.md](sidebar-width.md).

### Session activity projection

The client session-list `updatedAt` is the catalog last-prompt time (stale after
long turns), and projection-cache document mtime is rewritten by Host
maintenance (`session/end-seed`), so neither is authoritative. The feature
(`src/features/session-activity/`) now registers one client-visible Session
projection on `ctx.sessionProjections` (`powerSuiteActivity`, stateVersion 1).
Its state is folded from the committed event log on `ctx.sessionData`:

- `init(header, inheritedEventCount)` returns
  `{ lastActivityAt: header.createdAt, inheritedEventCount }`. The store keeps
  the inherited prefix length because `apply` receives no count; events with
  `event.seq < inheritedEventCount` are ignored, so a fork starts from its own
  creation time instead of its source's activity.
- `apply` advances `lastActivityAt` to a newer finite positive `event.time` for
  the explicit `ACTIVITY_EVENT_TYPES` allowlist only (turns, steps,
  messages/attempts; tools incl. PTC dispatch; job registered/settled; command
  runs; compaction start/end/prune/summary; subagent catalog/descriptor/policy;
  goal/todo; approvals and preset/plan/sandbox/model/permission selections;
  working-directory/workspace/environment/deliverable/schedule changes; team traffic;
  image/offload; feedback; inbox splice; LLM retry; tool-workflow agent/run
  progress; and `hook/invoked`/`hook/result`, kept for forward compatibility).
  The explicit `NON_ACTIVITY_EVENT_TYPES` (`request/header`, `request/context`,
  `session/title`, `session/title-llm-request`, `session/end-seed`,
  `session-log-deepseek/delivery-accepted`,
  `web/deepseek-search-llm-request`), seed-pattern variants, and unknown
  future/plugin types never advance it. The state schema and the wire view
  schema are Zod schemas; the client view is the numeric `lastActivityAt`.
- The default `wire.summary` carries that view in every Session summary, so the
  client reads `projectionsBySession[id].values.powerSuiteActivity` from its
  Session-list snapshot and folds it in as
  `effectiveUpdatedAt = max(summary.updatedAt, activity[id])` for card
  retention/order/time, bucket recency, child timestamps, and read-baseline
  raising.
- DSH's cold Session list serves summary views from cached checkpoint rows only.
  A background activation pass therefore backfills stored cold Sessions within
  the 30-day retention horizon (plus pinned Sessions, which never retire) whose
  cache row lacks `powerSuiteActivity`: it
  folds the state through `ctx.sessionData` and writes the cache record with a
  read data view (not entering or announcing the Session), skipping any Session
  that already has the row. Until that row exists (or the Session is opened) the
  client falls back to `summary.updatedAt`; the backfilled value applies on the
  next Session-list read.
- There is no Host document, event listener, baseline seed, route or activity
  poll anymore. The old `$DSH_HOME/dsh-power-suite/session-activity.json` is no
  longer read or written; the file is left on disk for a rollback. Sessions
  recompute exactly from their logs, so the old cache-time approximations are
  replaced. A Session with no usable `createdAt` starts at 0 and its summary
  timestamp stays in charge.
- `stateVersion` is 1. Bumping it when the fold semantics change only
  invalidates stored checkpoint rows and re-folds from the log; no data
  migration is needed because the state is pure. Host code changes need a
  plugin Host recompose (no DSH restart).

### Prompt history

The route reads the Session log rather than the loaded chat window, so prompts
from earlier pages are recallable. `GET /api/prompt-history.list` folds human
`user/message` events into oldest-first entries `{ seq, text, at }`, capped at
500. `at` is the event's epoch-millisecond time, or `null` when the recorded
event has no usable time; a Host that predates timestamps omits the field, and
the browser tolerates both shapes.

`GET /api/prompt-history.search?query=<text>` searches human prompts across
every stored Session through the optional `ctx.get('sessionSearch')` service.
It sends `{ query, fields: ['prompt'] }` and keeps only `prompt`-field hits,
returning `{ available, items: [{ sessionId, title?, snippet, highlights, seq?,
time? }], hasMore, complete }`. No service or a disabled provider answers
`available: false`; the module does not add `sessionSearch` to the Host
`inject` list, so the suite still loads in compositions without a Session
search provider. The handler documents the `400 bad-request`,
`503 search-unavailable`, `500 search-failed`, and `499 aborted` outcomes.
Highlights are passed through as half-open UTF-16 intervals; `seq` and `time`
are the matched prompt event's positions when the provider supplies them.

### Workspace presets and settings

Both features persist small JSON documents in the suite's Host storage. The
settings document is schema version 2 and holds the prompt-history modifier mode
plus the two Dynamic Workspaces retention windows: `recentSessionMinutes`
(finished-Session retention, 1/2/6/12/24 hours, default 120) and
`activeProjectDays` (Active-project retention, 1/3/7/14/30 days, default 7).
Version-1 files (modifier only) migrate to the default windows on read; the
Plugins page edits the same authenticated route. The preset map is keyed by
Workspace id. Neither writes into session logs.

The suite's Plugins-page settings section hides the bundle page's auto-rendered
package README document (`[data-detail-document]`) while the section is mounted
and restores it on unmount, so the page shows only the real controls.

### Interrupted sessions

The Host folds `turn/start` and `turn/end` events and treats a turn as
resumable when its end reason is `interrupted`, `error`, or `max-tokens`, when it
was `aborted` with the `disposed` or legacy cause, or when the log ends inside an
open turn and the Agent is no longer running. Deliberate endings (`completed`,
`blocked`, `forked`, user/parent/hook cancellation) are not marked. Results are
cached and refreshed from `session/event`; the route supports a `refresh` query
for explicit re-reads. `GET /api/power-suite.interrupted-events` is an
authenticated SSE stream that invalidates affected browser caches on
`turn/start`/`turn/end` (`{sessionId, parentSession, event}`), with a 25 s
heartbeat and the 20 s browser poll as fallback.

### Update check and release notes

The update notice's Host half answers
`GET /api/power-suite.update?lang=<locale id>` through
`ctx.connection.fetch.register` (`no-store`, never 5xx). It reads the running
`package.json` version, requests the npm `latest` dist-tag derived from the
package name (`https://registry.npmjs.org/@zephinel%2Fdsh-power-suite/latest`,
5 s `AbortSignal.timeout`), compares only stable `x.y.z` versions, and returns
`{ current, latest, updateAvailable, highlights }` — `current: "0.0.0"` when the
running version is unreadable, `latest: null` on a registry failure,
`highlights: []` when the notes cannot be read. The route registers no service,
writes no file, and logs nothing to a Session log; it is cached in the Host
process, not per browser.

Highlights are **pinned to the published tag**, not read from npm metadata: the
`repository` field yields
`https://raw.githubusercontent.com/Zephinel/dsh-power-suite/v<latest>/release-notes/<latest>.md`
(or `<latest>.en.md` for the `en` variant, falling back to the default file). A
pure parser takes the bullet list of the `## Highlights` section up to the next
heading, strips inline Markdown, and caps the result at six items. The registry
read and the per-language notes are cached for **6 h** on success and **5 min**
on failure (`latest: null`), with one shared promise per in-flight language so a
burst of pages cannot duplicate network reads. The repository must stay public
for notes to resolve; version prompts still work without them.

## Browser half

`src/client.js` is loaded by `window.__ModuleLoader__.load`. Its `apply`
registers slots, context menus, and the plugin settings surface
through the injected client services (`slots`, `locale`,
`sidebarRight`, `contextMenus`, `remote`, `remote:agentPresets`, `uiWorkspace`,
`sessions`).

The client talks to the Host only over the authenticated routes above; it never
imports Host code. Feature copy is registered through per-feature locale
namespaces (`sessionArtifacts`, `workspacePresets`, `dynamicWorkspaces`,
`composerImageGallery`, `powerSuitePromptHistoryPreview`, `powerSuiteInterrupted`,
`powerSuiteSettings`, `powerSuiteAnnotation`, `powerSuiteUpdate`,
`powerSuitePendingInput`) so the en/zh
dictionaries stay aligned. The client entry also injects the shell's `sessions`
listing service for the prompt-history preview's parent-Session rows.

### Dynamic Workspaces

The one feature that augments a native surface instead of contributing a slot
surface of its own. A `shell.overlay` seat reads the browser's Session, Session
status, and Workspace stores, inserts a summary card above the native Workspaces
header and two bucket headers into the native `[role="tree"]`, and writes flex
`order` values on the native group sections to band Active Projects above
Inactive Projects. Inside the card, running, recent, and direct subagent
Sessions are derived from the same stores: each row is framed by a 16 px
**disclosure cell** at its far left (the shell's filled `triangle-right-fill`
arrow, rotated 90° when open) and a 46 px **trailing cell** at its right edge —
title (its right edge faded by a mask while clipped) → **time** (right-aligned,
10 px, tabular numerals, tertiary label) — so parent and nested subagent rows
end their times 8 px inside the row's right edge (the native Session-row
inset), the same x the native Session rows use;
nested subagent rows have no New session action (their trailing cell holds only
the time, and an interrupted child keeps only Continue beside its badge), and
the header joins the same columns (indicator on the rows' leading-glyph column,
count badge above the trailing cell, chevron closing the card on the row's
8 px-inset right edge). Each row's workspace title/path, status, last-active time,
subagent count, and the three native Session figures live in a native-style
hover card that does not capture the pointer and follows the active theme
(flush left edge, borderless, shell elevation/typography): light mode paints a
white surface with the light label tokens (title `#0f1115`, secondary
`#61666b`, tertiary `#81858c`), dark mode keeps the `#2C2C2E`
`--dsw-hovercard-bg` recipe. The shell's own native session-info hover card is
not extended (no class-name override and no injected statistics), but in light
mode the plugin remaps the shell's `--dsw-alias-hovercard-bg` and
`--dsw-alias-hovercard-label-*` aliases to those same tokens, so the shell card
shares the plugin card's light surface and label steps (the Workspace-row hover
card and any other shell surface reading the aliases follow too; each keeps its
own geometry); dark mode keeps the shell's dark recipe. The same
theme-following recipe is used by the other plugin tooltip-like surfaces
(Artifact Quick Look, prompt-history cards, and the annotation
popover/detail/note surfaces and composer chip hover preview).
Running & recent row titles and minor icons use the native Workspace
title/icon tokens in light mode (brand glyph stays primary; dark unchanged), and
the plugin hover card uses a 320 px width. The figures come from the injected `sessions` service's
`projectionsBySession` map — live Sessions are push-seeded, a cold persisted
Session gets exactly one deduplicated `refreshProjections` read on first hover,
and each section is omitted when its projection data is absent (no loading
state). Both retention windows are Host settings: finished-Session retention
(`recentSessionMinutes`) bounds the card and its nested subagent rows, and
Active-project retention (`activeProjectDays`) bounds the Active bucket, with
running Sessions always listed and always active. The card header's indicator is
a blue pulsing business-primary dot while any listed Session runs and the white
RemixIcon `deepseek-fill` brand glyph when nothing runs, horizontally centred on
the same glyph column as the row glyphs and followed by the title one label gap
later; the header chevron folds the card from its right edge, above the time
cell. Card
state is Host-backed: read baselines sync through `api/power-suite.read-acks`,
and card retention/times use the `powerSuiteActivity` Session projection where
the catalog time is stale (native sidebar times stay catalog-based). The
row of the Session currently open in the main view (`retainedBy.mainView > 0`)
carries `.psd-run-current` / `aria-current="true"`, the owning native Workspace
row carries `data-psd-current-workspace`, and the native sidebar Session row of
that Session carries `data-psd-current-session`; all of them get an internal
**rainbow atmosphere**: a clipped absolutely-positioned wrapper inside the row's
own rounded rectangle containing a small Canvas-2D gas renderer (broad prism
wash + drifting radial blobs; dark theme uses a screen blend with the softened
pastel recipe, light theme a multiply blend), then a faint contrast scrim (white
veil in both themes after the dark-mode softening), then the untouched real
content raised above both layers. The
effect is `pointer-events: none`, changes no geometry, runs only for highlighted
rows (and pauses in hidden tabs), draws a single static frame under reduced
motion, and is removed with the marker on session switch/unload. The leading glyph has three states: the shell loading indicator while
running, the green done dot while a completion is unread, and the white
`sparkling-line` glyph once the Session has been opened and the completion
acknowledged (nested subagent rows use `robot-2-line`); the header's all-complete
indicator uses the brand `deepseek-fill` glyph. Read state is derived from the
Host-shared baseline (`baseline >= activity - 1000 ms`), not from running status.
Rows carry a hover/focus-revealed **Continue** (interrupted only; opens the
Session and then sends the continuation) and, on parent rows, **New session**
(creates a blank Session in the row's cwd and opens it). Main parent rows also
carry the card's **title-left pin button**, the only pin owner: the pin is the
card's own Host-shared state (see *Session pins* above), deliberately
independent of the native sidebar pin list, and its slot is collapsed at rest —
hover/focus expands the slot first and then fades the in/out button (220 ms
expand/collapse, 160 ms fades, instant under reduced motion) while pinned rows
keep the filled business-primary marker and its space permanently plus a subtle
violet tint (a single row-level layer; the body pill stays transparent). Pinned
main Sessions sort first (newest activity first) and never retire with the
finished-Session retention window; unpin re-derives the row under the ordinary
rules from its original end time. Top-level rows (the current rainbow row included)
expose the native Session actions behind a "…" trigger in the right-anchored
trailing cell: the row keeps its time at rest, and hover/focus (or an open menu)
hides the time and reveals the trigger plus the New session button in the same
cell, restoring the time on leave. The row bar is the only hover surface: no
control paints its own block or brightness step, the trigger and New session
included, and the revealed glyphs read at the title colour (plus the keyboard
`focus-visible` ring). Nested subagent rows have no trigger. The trigger opens
the shell's **native shared context-menu popup** against a plugin-owned
captured-target kind (`powerSuiteSession`); a registered contribution resolves
the native `session` target and hands the popup delegating actions that copy the
native presentation fields (label, keyed icon, command id, disabled/danger
flags, separators, the `afterContent` footer and nested children) and run the
nested native `select` with the original namespaced id, so Rename, Fork, Copy
Session ID, Show in Finder, Archive and any plugin-contributed action keep their
native behavior and rendering. The **Pin/Unpin contribution is the only one
filtered out** (the pin button owns pinning). The trigger is focused before
opening so the shared popup restores focus to it, `data-menu-open` mirrors the
shared popup's active target, and a DSH build without `contextMenus.open`
renders no trigger.
Pending-interaction flags are a client-only addition: the seat subscribes to
`props.useSessionStatus` (the same `SessionStatus.pendingInteraction` the native
composer cards use), derives every waiting Session other than the one open in
the main view (kinds `question`, `plan-review`, `approval`; explicitly idle,
blank, subagent, archived, and current Sessions filtered out), and renders one
amber Remix `flag-fill` per waiting row. In the Running & recent card the flag
replaces the row's fixed leading-glyph cell (state dot / sparkle / robot hidden,
title position unchanged); in the native Workspaces tree a small decoration
puts the same flag inside the row's fixed leading slot (title position
unchanged) and removes it when the Session settles/archives. The flag is
decorative: it registers no Host route, writes no store, and adds no click
handler — the row still opens its Session and the native composer card remains
the answering surface. No nodes are inserted outside the existing rows, and the
flag disappears on the next render once the Session becomes current, the
interaction settles, or it is archived (one flag per Session, because
`pendingInteraction` is one per Session).

While UI-element
annotation mode is active the hover card is pinned for pointer/selection
(`data-psd-hovercard`, `data-psd-pinned`, `pointer-events: auto`, z-index 120)
and clears on the annotation mode-state event or mode exit. The card body hides
its scrollbar, rows have no native tooltips, the row bar is the only hover
surface (the leading disclosure triangle paints no block of its own), and the
body highlight keeps 8 px horizontal inner padding. The Active/Inactive fold state persists in browser `localStorage` and
is applied on the first observable paint through a persisted bucket
classification cache that live data corrects once the Session store hydrates.
A parent counts as active while a direct child runs. A `MutationObserver` on the
sidebar reconciles the foreign nodes after native re-renders; unload removes them
and restores the inline styles. The native browser keeps owning every row, menu,
search, drag, and dialog. See [dynamic-workspaces.md](dynamic-workspaces.md).

### Session panel

Two entries use DSH 0.4.0's native Session panel contract; the plugin adds no
panel chrome of its own.

- **Pending input.** `installPendingActivity` registers one
  `sessionPanelActivities` section (order **150**, between change requests and
  subagents). Its `observe(sessionId)` reads `uiSession:sessionStatus` and
  subscribes to that table and to locale changes; while `pendingInteraction`
  is set it reports a single `attention` item, with question text or the
  approval reason as hover-card detail. The item has no stop or answer action:
  the composer's question/approval card stays the answering surface. Both the
  activity service and the status table are optional through `ctx.inject`, so a
  composition without them simply shows no section.
- **Artifacts shortcut.** The Environment row (slot
  `conversation.session.panel.environment.row`, id
  `power-suite.artifacts-entry`, order **50**) follows the panel's native row
  contract. Clicking it queues a per-Session request in
  `artifacts/view-request.ts` and calls `sidebarRight.openTab('files')`; the
  Files-header action in the pane that call will land on (the active docked
  pane, else the first docked pane when a float holds focus) consumes the
  request and dispatches an idempotent `open` phase transition. The row also
  renders only for the Session the root right Sidebar is mounted for: an
  embedded ChatView bound to another Session hides it so the Sidebar can never
  open the on-screen Session instead. That covers an
  already-mounted Files tab and a closed right Sidebar, and the row never
  fetches the list itself.

### Prompt history rail

A `conversation.input.dock` registration supplies the Session-scoped hooks
(`sessionId`, `useInput`, `inputActions`, `t`), but the component renders nothing
in the composer flow. The rail is portaled **inside the native Session-history
turn-rail frame** and placed by CSS directly below its marks on the same 28 px
column (`top: calc(100% + 10px)`, native `--turn-rail-band` height cap), so
sticky positioning, dock/sidebar drag tracking and narrow-container hiding all
come from the shell. The rail measures which side the native frame sits on
(`data-psp-side="left" | "right"`; left on DSH 0.3.0, right on earlier hosts)
and mirrors its tick, divider and search-toggle alignment; the hover preview and
search cards open on the transcript-facing side. A small measurement only
supplies the edge and composer top for the body-portaled cards. The
hover preview and search cards are portaled to the document body (the native
frame is transformed/contained, so fixed-position overlays inside it would
resolve against the frame) and use viewport coordinates. Its marks reuse the
native turn-rail tick style (20 x 2 px, 60 % width at rest, 90 % on hover,
aligned on the native column), with a horizontal 32 x 1 divider and no visible
scrollbar; a long history caps at the native band and scrolls its ticks
internally behind 24 px fade masks while the pinned 20 x 22 search button stays
at the foot. The full-text hover card follows the native preview card style
(line-clamped, panel elevation). The search card opens directly below the pinned
magnifier, aligned on the rail column's outer edge (left edge on DSH 0.3.0), or,
with no room above the composer, on the transcript-facing side of the
magnifier, 8 px from the button, clamped above the composer. A clicked prompt is
copied silently through the Session input's `setDraft` — exact draft text and
composer focus, with no confirmation chip, icon, or animation.
Registration id
`power-suite.prompt-history-preview`, order 100, locale namespace
`powerSuitePromptHistoryPreview`.

Cross-Session prompt search lives in the prompt-history search card's
**Search all sessions** checkbox (off by default). The card calls
`src/browser/prompt-history/cross-session.ts`: `searchPromptHistory` fetches
the Host route and normalizes the response, and `highlightPromptSnippet`
splits each excerpt around clamped, merged highlight spans. The card keeps
local current-Session filtering while the checkbox is off and shows debounced
Host results below the field when it is on. Selecting a result opens the
Session through `uiWorkspace.openSession`. Requests debounce for 200 ms and
abort when the query changes or the search closes.

### Draft attachment memory

An invisible Seat in `conversation.input.overlay` (id
`power-suite.draft-attachments`) works around a shell limitation: the shell
persists a Session draft's text and reference chips, but browser-owned
attachment Files live only in the mounted input controller. While a Session's
composer is mounted, the Seat captures Files from paste, drop, and picker events
(<= 20 files per Session, <= 8 Sessions, page lifetime) and, when the Session is
shown again with no attachment restored by the shell, re-introduces them through
the composer's own paste intake using a synthetic `ClipboardEvent` with a
`DataTransfer`. The cache clears on send and on explicit removal of every
restored attachment. No Host route and no storage writes: this is a page-lifetime
workaround, so a reload cannot restore Files. See
[draft-attachments.md](draft-attachments.md).

### Hover Quick Look

One hover card serves the Artifacts panel and the native workspace-files list. Row
hover detection accepts both `data-artifact-path` (generated/workspace rows) and
`data-artifact-provided` (provided rows); a provided entry carries its
`attachmentId`, recorded media type/bytes/dimensions, and attachment-route
inline/download URLs. Workspace files fetch their descriptor from the
`api/session-artifacts.preview` route; provided images and media render through
the verified attachment route, provided text-like files are fetched read-only and
clipped at 64 KiB, and other provided types show the unavailable state. The card's
Open/Download controls reuse the originating row's actions, so provided rows use
their attachment URLs.

`positionQuickLook` always assigns an explicit card height — the default 570 x 360
px (clamped to the viewport, overridden by a remembered/resized size) — because
the content layers are absolutely positioned inside the body and a height-less
card collapsed to header and footer. Layer mounting no longer relies on an inline
opacity style or an animation finishing, so a throttled/canceled animation cannot
leave the content invisible.

### UI element annotation

A **browser-only** feature: it has no Host route, service, Session-log write, or
profile change. One `//#region feature: ui element annotation` in
[`src/client.js`](https://github.com/Zephinel/dsh-power-suite/blob/main/src/client.js) is installed through `ctx.effect` by
`installUiAnnotation(ctx)`, which registers a `shell.overlay` seat and a
renderless `conversation.input.overlay` seat, injects one
`<style data-power-suite-css="ui-annotation">`, creates the controller singleton,
and returns a disposer. An install guard keeps reconnects/HMR idempotent: one
launcher and one listener set. The launcher floats only while the mode is off;
activating the mode fades/scales it out in place (there is no docked or flying
copy in the rail header), and a full exit restores it at the remembered floating
position. Leaving the mode with records asks for confirmation and clears the
annotation records, so a re-entry starts empty. The overlay seat renders the
launcher, rail,
highlight layer, note popover, and feedback toast with React; the conversation
seat keeps the module bridge (`sessionId`, `inputActions`; the slot contract
passes **no `draft` prop**) current because the root overlay does not receive the
Session hooks as props. Locale namespace
`powerSuiteAnnotation`, class prefix `psa-`, DOM markers `data-psa-*`.

The layout is a frame `padding-right` change, never a CSS transform. On
activation the frame receives `data-psa-frame`, `padding-right = railWidth px`,
and a `--psa-rail-width` custom property; the rail width is
`clamp(188, round(0.116 * innerWidth), 236)` px. The frame's content box shrinks:
the left sidebar keeps its width while the conversation column and the native
right sidebar give up the rail width, so the fixed rail occupies the **rightmost
strip, right of the native right column**. The shell frame (`.pI_x6G_frame`) is
`position: relative` and carries the `padding-right`; its direct child
`.pI_x6G_overlayLayer` is `position: absolute; inset: 0`, so it fills the frame's
**padding box** and **does span the rail strip** — only native content inside the
content box is pushed left, and the rail is a separate fixed element painted
above the overlay layer. The padding transition is 180 ms
and disabled under `prefers-reduced-motion`. Resize recomputes the layout
(debounced): `innerWidth - leftSidebarWidth - rightSidebarWidth - railWidth >=
560` keeps the shrink layout; otherwise the rail overlays the right edge and can
collapse to 48 px. Exiting restores the frame's previous inline `padding-right`
and rail-width property exactly (removing them only when the plugin set them) and
clears the marker after the transition; the inline grid style is never touched.
While annotation is active the prompt-history rail family (rail, search card,
preview card, divider, toggle) stays visible and annotatable — DSH 0.3.0 moved
the native turn rail and the prompt-history rail to the left edge, so they no
longer overlap the annotation surface. The marquee adds at most the 24 most
specific intersecting candidates.

While active, window capture-phase listeners consume `pointerdown`, `pointerup`,
`mousedown`, `mouseup`, `click`, `auxclick`, `dblclick`, `contextmenu`, and
`dragstart` with `preventDefault` + `stopImmediatePropagation` except over
a `[data-psa-own]` ancestor, so a native control under the pointer (for example
**New session**) cannot act; every feature UI node is inside such an ancestor
(the attribute is a guarantee on the ancestor, not on every nested node). Hover and marquee pause while the pass-through modifier is
held; the native events then reach the page unchanged and no click is
synthesized. Hover and click are **leaf-first**: pointer moves collect the
element ancestor chain (≤16 ancestors) with 0 `textContent` reads, and the
target is the deepest eligible element under the pointer (spans, inline SVG
paths, icons, timestamps, counters, then rows/buttons), walking up only for the
plugin's own UI, structural tags (html/body/script/style), or zero-size/hidden
nodes; the composer's editable internals still resolve to the composer region
and the chain is cut at a floating surface's root. Parent/Child walk the full
hovered chain (Child returns toward the deepest hovered element, Parent climbs
to the surface root/page container), and hovering a surface's background/padding
selects the whole surface. Expensive descriptors are built lazily for the
chosen element plus at most 2 context ancestors. The result is a plain-JSON
`ElementRef` with reliability-ordered selector candidates, a stable identity key,
sanitized text, and a small deterministic text digest used for change detection
(derived data only; no raw page text is kept in it); SVG/text-leaf targets keep
an honest locator/status even when it can only be structural. Selector candidates use
`globalThis.CSS` when available; the fallback hex-escapes a leading digit
(`#123abc` → `#\31 23abc`). A DOM-revision-aware
resolver re-finds the live node from the ordered candidates so scroll-frame
lookups stay bounded without trusting a stale first hit. The reducer (`off | idle |
inspect | selected | multi | collection`, a settings view flag, and transient
pass-through/boxing/drag states) is a pure function covered by the Node suite
through direct module imports; the factory test seam is retired except for the
`debugFallbackScanProbe` controller diagnostic.

Candidate picking treats **floating surfaces** as first-class: a chain whose
live hit is inside a contiguous `position: fixed|absolute` region with computed
`z-index >= 10` resolves to that surface's root by default (whole native hover
preview card or the plugin's own pinned card), and the Parent/Child controls
drill into the surface's inner text blocks and controls; while the mode is
active the shell overlay's inline `z-index` is raised to 2000 (saved value and
priority restored on exit) so the outline paints above body-level hover cards,
and a 60 ms mutation-triggered hover recompute keeps up with surfaces that
appear while the pointer is stationary. A selected element becomes a **v2
record**: ordered selector candidates plus a uniquely verified CSS selector,
≤3 sanitized ancestors, surface/ephemeral flags, Session id with Workspace cwd
and basename, a query-free route, viewport, bounds, and a derived text digest —
never outerHTML, input values, JS paths, XPath, or computed styles.

For text-bearing leaf targets the ref additionally carries fallback anchors —
a bounded absolute XPath, a normalized text quote (exact + prefix/suffix), a
container-relative text position, and a JS-path expression — resolved in the
order CSS candidates → text quote (position hint) → text position → XPath last;
candidate resolution
is two-phase (collect hit sets, prefer the first unique candidate by stability
tier; Ambiguous only when all identifying candidates are genuinely non-unique;
weak-strategy ambiguity continues down the chain), generated/hashed classes are
filtered out, and identity uses the verified unique selector. Capture
disambiguates quotes against occurrence-aware context and drops quotes it cannot
make unique; one rendered-text pipeline (`<br>`/block boundaries → space with a
rendered→raw offset map) feeds quote and position; fallback resolution is
**CSS → text quote (position hint) → text position → XPath last**, validated in
one boundary (tag/digest/accessible name/proximity) with scored approximate
matching (approximate hits cap below Resolved; ties stay ambiguous). Fallback
status/nodes are cached per `(record id, DOM revision)` with bounded scans, and
a weak-identity gate keeps icon-only/tag-only records from resolving through
structural fallbacks: a verified unique selector only counts as identity while
it still resolves to one connected/visible element, structural hits pass a
Hypothesis-style quote assertion and captured-ancestor corroboration, and
weak-identity records without a quote are Missing (no mark on a look-alike;
copy uses saved anchors when the target is not live). Removed floating/ephemeral surfaces report Missing for every
outcome through one `annotationEphemeralOutcome` gate (a still-present surface
keeps honest outcomes; the conservative transient-Changed policy is
documented). For descendant text anchors the captured scope is authoritative: the recorded
`textPosition.container` is searched first and a unique in-scope target wins
even when identical text exists elsewhere; multiple distinct in-scope targets
are terminal ambiguous (later text-position/XPath fallbacks cannot override),
and only an empty/missing scope falls through to the bounded document scan.
Non-leaf targets with text descendants additionally capture a descendant
text anchor (first text leaf quote/position + leaf tag, ancestor chain and a
stable-attribute signature); the resolver climbs a text hit to the closest
ancestor matching tag+signature, and same-text decoys stay ambiguous. Weak
structural hits carry `confidence:'weak'` and are labelled "Unverifiable · weak
identity" rather than Content changed, while the capture scope-climb probe uses
the rendered-text pipeline and fallback scans/cache misses are counted for a
test-only probe. The four statuses stay honest (unique text match resolves, duplicates stay ambiguous, changed
text is content-changed) and the UI shows which strategy resolved the target.
Records persist in a browser-owned **v3** document
(`power-suite.ui-annotation.annotations`, 250 ms debounced writes, flush on mode
exit/dispose/visibility change, tolerant v1/v2→singles migration, 100-element
cap counting singles + group items with a visible refusal) and are restored on
reload, re-resolving their four live statuses. Multi-selections settle into one
**batch group** (single shared requirement, N element items) after a short
settle delay; the group inserts as one `UI annotations × N` chip serialized as a
single request (shared requirement header + numbered references with honest
status lines). Annotated elements of the current Session keep a page mark with a
numbered requirement badge. While a floating-surface selection's popover is active the controller pins that
surface open (capture-phase suppression of `mouseout`/`mouseleave`/`pointerout`/
`pointerleave` scoped to the surface root and its ancestors) so editing the
requirement cannot unmount the target; the pin is released on popover close,
selection clear or mode exit. If the surface still disappears, only the live
status line changes — the locator summary keeps the captured candidates. A
hover-intent detail card carries the requirement, locator, position,
Session/Workspace, status, and surface marker with edit/relocate/copy-locator/
delete actions, and the requirement popover commits or updates the record,
deletes it with a 5 s undo slot, and auto-dismisses after either action. The
right rail's **default body** is the managed annotation sidebar (no status or
Collection entry to click through): the header carries the title, total badge,
selection hint, an info (i) icon (opens a borderless modifier-settings popover with two
custom segmented controls; document-level Esc closes the popover),
collapse and exit. It widens to `clamp(320px, 24vw, 420px)` (the frame
padding and canvas follow; settings keeps the same wide width to avoid a jump)
and renders an **Annotations** header with a total badge, **All / Singles /
Groups** filters with live counts, a unified list of single rows and collapsible
group cards
(shared requirement, item count, always-visible edit/delete/insert actions,
Selector/Page/Session metadata and updated time), empty/filter-empty states, a
list toolbar with **Select current session**, **Clear selection**, **Delete
selected** (undoable) and **Insert all into composer**, and a two-action footer.
Groups insert as one grouped batch chip; a group keeps ONE ordinal shared by
all of its items (page marks show the group number, never an incrementing
sequence). The footer's primary (**Add annotation** / **Insert all into
composer**, or **Save change** / **Save as group** while a selection is active)
and danger (**Cancel annotation**) actions share equal width; the danger
action, the header exit and the final Esc step open a confirmation and, on
confirm (**Clear & exit**), clear every single/group record (marks and
persisted v3 document) before exiting — a re-entry starts empty.

Annotation reference chips also carry a hover preview: the browser watches the
shell's `[data-composer-chip="ui-annotation"]` markup, looks the record up in the
local store, and shows the custom detail tooltip anchored to the chip (pointer
transparent, no focus steal, dismissed on leave/Esc/scroll), plus an own 16 px ×
overlay on hover/focus that removes exactly that reference chip through the
composer's Lexical editor (one undo step; the shell chip DOM is never mutated). Chat-flow picks
capture `data-chat-node-key`/`data-chat-anchor-key`/`data-chat-group-key`/
`data-chat-turn`/`data-chat-flow-key` as stable selector anchors so a leaf in
a streaming/virtualized message resolves across re-renders; the resolution
statuses stay honest and pre-fix records are not auto-remapped.

Insertion uses the shell's **native composer inline reference chips**:
`installUiAnnotation` dynamically injects `conversation` and `inputTriggers`
(so a composition without the chat surface still loads and falls back), a
Session-scoped `@` trigger source exposes the current Session's records (≤20,
no empty group), and the annotation controller resolves
`sessions.scope(sessionId)` → `conversation.input.for(actx).insertReference(ref,
captureInsertion())`. One chip is inserted for a single reference and one
grouped `UI annotations × N` chip for a batch; the trigger source's
`serializeReference` reuses the existing quick-reference/batch serializers at
send time (deleted batch members are skipped with an honest removed-count line,
and a missing single record invalidates the chip so the send is blocked), with a
plain-text fallback plus explanation when the chip services or span are
unavailable. The semantic insertion path preserves the draft and caret, is one
undo step, never sends, and focuses the composer afterwards. With no
conversation seat (Start page, no Session) the rail shows the open-a-Session
notice, insert/batch actions stay disabled, and the launcher, rail, marks, and
collection keep working.

Two lifecycle boundaries are deliberate: exiting the mode removes the
mode-scoped capture listeners, layout, rail DOM, popover/detail/mark DOM,
hover/selection/box state, and pending rAF work (an exit confirmed through the
cancel/exit dialog clears the persisted records before leaving, whereas a page
reload or plugin dispose keeps them); the plugin disposer additionally removes
the always-on launcher resize handler, the style tag, React roots, the
input-trigger source, and the rest. Four browser-local keys persist:
`power-suite.ui-annotation.settings` (the two modifiers),
`power-suite.ui-annotation.launcher` (position),
`power-suite.ui-annotation.rail-collapsed`, and the **v3** document carrying v2
records (`power-suite.ui-annotation.annotations`). See
[ui-annotation.md](ui-annotation.md).

### Update notice

A browser-only feature: the Host route above does the version math and notes
fetch, the client only decides whether and how to show the prompt. After `apply`
the controller waits **1.5 s**, fetches
`appUrl('/api/power-suite.update?lang=' + encodeURIComponent(activeLocale))`
with `cache: 'no-store'`, and checks **at most once per page load** — no
polling, no re-fetch on language switch. The active locale comes from the shell
locale service (falling back to `en`); the `highlights` the Host returns are
rendered as-is.

The prompt is a `shell.overlay` seat registered as
`{ name: 'shell.overlay', id: 'power-suite.update-prompt' }` — a
`position: fixed` card in the bottom-right corner inside the React-owned
overlay tree. It **never inserts a node into the sidebar, the native
`[role="tree"]`, or any other shell-owned DOM** (that sidebar-card approach was
the cause of the earlier boot deadlock and is retired), so it also has no
`MutationObserver`, no `insertBefore`, and no layout writes. The card is
`z-index: 70`, carries a layered inline-SVG brand mark, uses theme tokens only
(forced-colors fallback), has no animation, and closes on Escape or an outside
`pointerdown` as "later". Its actions are the Host contract's only consumer: the controller keeps
a small state machine (`hidden | shown`) and exposes
`getSnapshot`/`subscribe`, and `installUpdatePrompt` wires the locale
dictionary (`powerSuiteUpdate`) and the style tag
(`data-power-suite-css="update-check"`).

The only persisted client state is
`localStorage['power-suite.update-prompt']`
(`{ schema: 1, laterVersion, laterClicks, silencedVersion }`). "Later" counts
per version, three "later" clicks make **不再提醒** available, and silencing
affects only the current `latest`; when the route proves there is no update the
state is cleared, while `latest: null` keeps it (a registry hiccup must not
erase a silence). Corrupt/unknown storage is treated as empty, and unavailable
`localStorage` keeps the state in memory for the page. The **更新** action calls
the optional `pluginNavigation.openBundle('@zephinel/dsh-power-suite')` inject
(no plugin navigation keeps the card open); the plugin never installs anything
itself. A user action invalidates any in-flight check, so a late response cannot
re-open a card the user just dismissed.

### Slots used

| Slot | Purpose |
|---|---|
| `sidebar.right.tab.files.actions` | Artifacts toggle button in the native Files pane header (opens the in-pane artifacts overlay) |
| `conversation.session.panel.environment.row` | Artifacts shortcut row in the Session panel's Environment section (opens the Files-tab artifacts view) |
| `contextMenu.icon` | Workspace menu icon |
| `contextMenus.register` (`workspace`) | Default agent preset submenu |
| `conversation.input.overlay` | Renderless prompt-history keyboard seat, draft-attachment memory seat, and the annotation mode's Session bridge seat (Session id, input actions, and the Session's cwd/workspace label mirrored from the slot's `useSessions` hook) |
| `conversation.input.dock` | Session hooks for the prompt-history rail hosted in the native turn-rail frame |
| `shell.overlay` | Frame-wide seats: Dynamic Workspaces sidebar augmentation (card, buckets, pin button, row "…" menu, pending-interaction flags), the composer image gallery (`composer-gallery` overlay for ≥2 pasted screenshots), the UI element annotation launcher/rail/popover, and the update notice card (`power-suite.update-prompt`) |
| `plugins.bundle.config` | Plugin settings page |
| `sidebar.session.row.leading` | Interrupted-session badge plus the hover/focus inline Continue triangle |

## Invariants

- One plugin row; features never register a second Loader entry.
- Host routes stay under `/api/` and are authenticated.
- Browser code uses theme tokens and native icons; no fixed palette of its own.
- Native-surface enhancements augment the shipped DOM with sibling nodes and
  inline `order`/`display` only; they never replace or re-render the native
  subtree, and unload removes every inserted node and restores every touched
  style.
- Missing/unknown data is hidden or explained; it is never rendered as a dead
  artifact row or a fake interrupted state.
- Session workspace artifact reads for a remote execution host go through
  DSH's authorized `workspaceFiles` scope; a `hostId` is never resolved by
  falling back to the local filesystem.
- Pure state derivation lives in feature modules and is covered by
  `node:test`; UI wiring stays in `src/client.js`.
- The update notice is a `shell.overlay` seat: it never inserts nodes into the
  sidebar/native tree, never performs an install, and its only persisted state
  is the browser-local `power-suite.update-prompt` document. The Host route that
  feeds it is read-only and cached in-process.
- The Dynamic Workspaces pin state has exactly one durable owner (the
  `session-pins` Host document) and one UI owner (the card's title-left pin
  button): the row "…" menu renders native action contributions but always
  filters the Pin/Unpin entry, and the card never reads or writes the native
  sidebar pin list.
- The Dynamic Workspaces row menu and pending-interaction flags are
  browser-only surfaces: the menu registers one captured-target provider
  (`powerSuiteSession`) that delegates to the native Session contributions and
  filters the Pin/Unpin entry, while the flags are derived from
  `SessionStatus.pendingInteraction` and occupy the row's fixed leading cell —
  the card replaces its 16 px glyph cell, the native tree row puts the flag in
  its fixed leading slot (falling back to a before-`_title` insert only when the
  slot is absent); neither adds a Host route or store.
- The UI element annotation mode stays browser-only: it adds no Host route,
  service, Session-log write, or profile change. Its v2 records are browser
  `localStorage` memory (capped at 100, never synced); the two modifiers,
  launcher position, rail-collapsed flag, and records document are the only
  persisted browser state.
- The left sidebar width has one durable owner (the `sidebar-width` Host
  document) and one write path (the shell's own `actions.setSidebar`): the
  feature never persists the collapsed `0`, never patches the shell package, and
  degrades to inert when the pinned layout-store seat is unavailable.

## Verification

`npm run check` runs the same syntax/manifest checks CI uses; `npm test` runs the
pure-logic suites. See [verification.md](verification.md) for the current
evidence and [development.md](development.md) for the local loop.
