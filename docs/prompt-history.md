# Prompt history

A DSH Power Suite feature with two surfaces over the same Session history. The
configured modifier + **↑ / ↓** in the composer walks through the prompts you
already sent in this Session, shell-style. A vertical **history rail** at the
conversation's turn-rail column (the left edge on DSH 0.3.0; the right edge on earlier hosts) lists the same prompts as tick marks, with a full-text
hover preview, an inline search, and click-to-copy. Both read the Session log, so
prompts from earlier pages of a long Session are included.

The keyboard shortcut defaults to ⌘ on macOS and Ctrl on Windows and Linux; the
[Settings](settings.md) section on the bundle's Plugins page changes it to
Option on macOS (Alt on Windows and Linux), Control on macOS, Shift, or turns
the shortcut off. The option labels follow the current platform. A recalled or copied prompt is
ordinary draft text — edit it and send it again. Plain arrow keys keep their
original caret behavior.

## Use it

1. Click into the composer (any draft content works — the modifier states the
   intent).
2. **⌘↑** recalls the most recently sent prompt, then **⌘↑** again for older
   ones. At the oldest prompt, ⌘↑ stays there.
3. **⌘↓** walks toward newer prompts. One ⌘↓ past the newest restores the draft
   you had before browsing.
4. Plain ↑/↓ are untouched: they move the caret, also inside a recalled
   multi-line prompt. Editing or sending leaves browsing, so the chip-like
   history state never lingers.

The first ⌘↑ is consumed even if the history is still loading; the recall lands
as soon as it arrives. History refreshes when the Session changes and after a
send, so your own new prompt is recallable immediately.

## History rail

The rail renders **inside the native Session-history turn-rail frame**, directly
below its marks and sharing its column, instead of being positioned as a separate
fixed overlay. The shell owns that frame's side, sticky band, dock/sidebar
drag tracking and narrow-container hiding, so the prompt rail inherits all of
them with no JavaScript position updates (native CSS puts it at the column's
edge and `top: calc(100% + 10px)` with the native band height). DSH 0.3.0 moved
that frame from the conversation's right edge to its left edge, so the
prompt-history rail measures which side the native frame sits on
(`data-psp-side="left" | "right"`) and mirrors itself: on the left side its
ticks grow rightward from the column's left edge, the divider is left-aligned
and the search control overhangs the left edge. A horizontal divider
(a 32 x 1 px line, aligned on the column's outer edge) separates
the native rail from the prompt marks. The hover preview and search cards still
portal to the page body because the native frame is transformed/contained, and
they remain viewport-fixed. The composer dock slot only supplies the
Session-scoped hooks: the component renders nothing in the composer flow — no
horizontal card and no Conversation History bar. The rail is absent while the
Session has no sent prompts, or when the native turn rail itself is absent
(the native TurnNavigator renders nothing for fewer than two turn items, so a
one-turn Session keeps the keyboard recall but has no rail).


- **Marks**: the prompts are native-style tick marks — 20 x 2 px, radius 2,
  aligned on the native turn-rail column's outer edge (left on DSH 0.3.0, right
  before), resting at 60 % width
  (`scaleX(0.6)`) in the border colour. Hovering a mark grows it to 90 % and
  switches it to the tertiary label colour; keyboard focus keeps the native
  hairline treatment (a brand-coloured tick at full width with a 20 px ring on
  the column's outer edge). The marks have a fixed pitch, oldest at the top and newest at
  the bottom (reading order, like a chat log), and the rail keeps the newest
  tick in view when the list loads or grows. The rail has no visible scrollbar
  but still scrolls with the wheel
  or trackpad when there are more prompts than fit, and it caps its height at
  the native turn-rail band/space below its frame (and at most 420 px), clipped
  so its chrome cannot paint over the composer: a long history scrolls its ticks
  inside that frame with 24 px fade masks at the top and bottom, while the
  search button stays pinned at the rail's foot. Each mark's
  accessible name carries the action and the prompt text (`Copy prompt #N: …`),
  so the visible tick never hides what the mark stands for.
- **Hover or keyboard focus**: a preview card opens on the **transcript-facing
  side** of the rail (to the right of the left-edge rail on DSH 0.3.0, to the left
  of the right-edge rail on earlier hosts) in the native preview style: at most 300 px wide, 10 x 12 px padding,
  `radius-lg`, background layer 1, the panel elevation, no border and no
  scrollbar. The prompt text is line-clamped to six lines (the full text stays
  in the mark's accessible name); the prompt's time is shown under it when the
  Host reports it. The card fades in over 120 ms, stays open while the pointer
  travels into it, and closes on scroll, resize, or shortly after leaving.
- **Click to copy**: clicking a mark (or pressing Enter on a focused one) puts
  the prompt into the composer draft and focuses the composer editor. The copy
  is **silent**: there is no confirmation chip, check icon, or animation, and
  nothing moves.
- **Search**: the magnifier is a 20 x 22 px button below the marks, aligned on
  the **visible resting tick column**: it overhangs the column's outer edge by
  4 px (left edge on DSH 0.3.0, right edge before), so the SVG/button centre sits
  at the centre of the 20 px tick at `scaleX(0.6)`. It stays pinned when the search opens — the
  button does not move or hide. The card appears
  **directly below the button** (aligned to the rail column's outer edge, up to
  300 px wide) when there is room above the composer; when the button sits close
  to the composer or the rail is long, the card instead flips to the
  **transcript side of the magnifier** — right of it on a left-edge rail
  (DSH 0.3.0), left of it on a right-edge rail — 8 px from the button, and is
  clamped above the composer. In both cases it is the same native-style card with an input.
  Matching is a case-insensitive substring over the prompt text; the card
  reports **Showing {count} of {total}** and shows **No matching prompts** when
  nothing matches. There is no close (×) button: a blank pointer press outside
  the card dismisses it and clears the filter, and Escape does the same and
  returns focus to the magnifier.
  A custom-styled **Search all sessions** checkbox sits at the right of the
  count row (`Showing {count} of {total}`) and defaults off. Off keeps the
  current-Session filtering above; on sends the trimmed query to the Host
  prompt-search route and lists matching user prompts from every Session.
- **Placement**: because the rail is a child of the native frame, its
  horizontal position, sticky vertical band, dock/sidebar drag behavior and
  narrow-container visibility are the native ones — no JavaScript loop positions
  the rail, and there is no scroll or drag catch-up. A small anchor measurement
  only places the body-portaled hover/search cards. It keeps the native
  column's 28 px width and 10 px gap below the native marks; a long prompt list
  scrolls inside the native band cap with the same top/bottom fades. The
  preview/search cards are body portals in viewport coordinates. The preview
  card re-anchors from the rail/toggle and composer geometry when opened or
  resized; the search card also re-anchors in a layout effect from its measured
  height whenever the query or its results grow, so a loading card and a full
  result list place themselves without covering the composer.

While UI-element annotation is active, the whole prompt-history rail family
(rail, search card, hover preview card, divider, and search toggle) stays visible
and annotatable. It used to be hidden in that mode because both surfaces shared
the conversation's right edge; DSH 0.3.0 moved the native turn rail (with the
prompt-history rail inside its frame) to the left edge, so they no longer
overlap.

The rail and the keyboard recall share one source, so both see the same
human-only prompts and the same 500-entry cap. The rail refetches per Session
and again when a turn finishes (the send that just completed appears then);
switching Sessions also clears the search and copied state. The Host fold
carries each prompt's event time, but it is served only after the plugin/Host
code is reloaded (a normal Host restart does that too); until then `at` is
absent, card times are hidden, and everything else keeps working.

## Cross-Session search

The prompt-history search card searches human prompts across every Session
through the Host `sessionSearch` service when its **Search all sessions**
checkbox is checked. The current Session's ticks still filter locally; below
the field the card shows a debounced result list with each matching Session's
title and a highlighted excerpt of the matching prompt. Selecting a result
opens that Session and closes the search. A **Searching…** note covers the
request, with explicit notes for an unavailable search provider, a failed
request, no matches, more matches than returned, and history that is not
indexed yet. Changing the query drops the previous query's hits immediately
and renders results only for the live query; status and result summaries are
announced in a polite live region. The card is anchored from its measured
height, so a growing result list re-anchors without covering the composer.

The search card sends only the trimmed query to
`GET /api/prompt-history.search?query=<text>`. The Host asks `sessionSearch` for
the `prompt` field only, so matches follow the same human-prompt rule as the
list route. Results carry `{ sessionId, title?, snippet, highlights, seq?, time? }`
where `highlights` are half-open UTF-16 intervals into `snippet`; the browser
splits the excerpt around them for rendering. A Session gets at most one
representative match, bounded by the search provider's configured default
limit. Requesting a Session search never creates an Agent or modifies a Session.

## Multi-line prompts

A recalled multi-line prompt is one history entry: ⌘↑ / ⌘↓ jump to the previous
or next prompt directly, without stopping on internal lines. Move inside its
lines with plain arrows or the mouse; those keys do not change the history
position.

## What counts as a prompt

- Human prompts of the current Session, read from the Session log (not just
  the chat window the browser has loaded): ordinary prompts and prompts
  admitted mid-turn — including ones from earlier pages of a long Session.
- Prompts that begin with `/` (commands) are included, exactly as sent.
- Only text is recalled. A prompt that carried only image or file attachments
  has no entry; a prompt with both text and attachments recalls its text (the
  attachments are not re-added).
- Injected user-role context — instructions, runtime context, skill catalogs —
  never appears: it is logged with a different source kind.
- At most the 500 most recent prompts are served.
- Every entry also records the event's sequence number and, when the log has
  one, the event time. The rail shows that time in the hover card; the keyboard
  recall ignores it.

## Keys

- **Modifier + ↑ / ↓** switches history. The modifier is required; no plain key
  is taken over. It defaults to the platform primary modifier, and
  [Settings](settings.md) shows the platform's own key labels: Command, Option,
  Control and Shift on macOS, or Ctrl, Alt and Shift on Windows and Linux, plus
  Off.
- **Plain ↑/↓, ←/→, Home/End** keep their original caret behavior, including
  inside a recalled multi-line prompt.
- **⇧, ⌥** with arrows keep their original selection or word/paragraph
  behavior; history is only the primary modifier with no other modifier.
- When a composer menu or listbox is open (the `/` and `@` trigger menus, the
  model or access menus), the history gesture stays out of the way.
- The composer in an ordinary chat is the only editor served; other inputs
  (rename dialogs, sidebar fields) keep native arrow behavior.

## Host route

The list comes from one authenticated exact route, behind the same browser
cookie and Host/Origin fence as the rest of the GUI:

- `GET /api/prompt-history.list?sessionId=<id>` →
  `{ sessionId, prompts: [{ seq, text, at }] }`, oldest first, capped at 500.
- `GET /api/prompt-history.search?query=<text>` →
  `{ available, items: [{ sessionId, title?, snippet, highlights, seq?, time? }], hasMore, complete }`.
  An empty or whitespace-only query is `400 { code: 'bad-request' }`. With no
  mounted provider or `capabilities().enabled === false`, the route answers
  `200 { available: false, items: [], hasMore: false, complete: false }`.
  Provider failures map to `503 search-unavailable` (disabled, closed, or
  source unavailable), `400 bad-request` (invalid query/filter/limit),
  `500 search-failed`, or `499 aborted` when the request signal aborts.

`seq` is the Session event sequence and `at` is that event's time in epoch
milliseconds, or `null` when the recorded event has no usable time. A Host built
before timestamps existed omits `at` entirely (it still sends `seq` and `text`):
the keyboard recall ignores it in every case, and the rail hides mark and card
times when no prompt has one.

The fold keeps only `user/message` events whose recorded source kind is
`user`, joins their text blocks, and skips blank results. Injected user-role
context is logged with a different source kind, so it never becomes a prompt.

## Limits

- **Recall and default search stay in the current Session.** Keyboard recall
  and the unchecked search card read only the current Session; there is no
  shell-wide recall. Cross-Session search is the explicit checkbox, and it needs
  a mounted, enabled Session search provider (otherwise the search card says
  search is unavailable). Search results are bounded by the provider and can be
  incomplete while its index builds.
- **Send-time refresh.** A prompt sent from another device while this page sits
  idle appears after the next send or page reload; the rail refreshes on a
  Session switch and on a finished turn.
- **Replacement, not insertion.** Recalling or clicking a rail mark replaces the
  whole draft text and drops inline reference chips (`@file`, session
  references); pending attachments are untouched.
- **Text only.** Attachment-only prompts never enter the list.
- **Same 500-entry cap on both surfaces.** The rail and the keyboard recall see
  the same newest 500 prompts; the unchecked search card filters only what was
  served for the current Session. The all-Sessions mode uses the search index
  instead, so it can return matches from beyond those 500 entries.
- **Timestamps need the matching Host.** Upgrading the package's browser code
  against a Host that still runs the old route keeps everything working without
  mark and card times; reload the Host plugin (or restart the Host) after
  upgrading so `at` is served.
