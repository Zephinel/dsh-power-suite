# Session panel

DSH's **Session panel** is the small floating panel toggled by the list button at
the top-right of the conversation (its accessible name is **Session panel** /
**会话面板**). The plugin adds two entries there and does not change the panel's
own chrome, layout or toggle.

## Pending input

The Session panel's activity area gains a **Pending input** section
(`power-suite.pending-input`, order **150**: after change requests at 100 and
before subagents at 200) while the current Session has a request waiting for the
user.

- The data comes from the client's own `SessionStatus.pendingInteraction`
  (`uiSession.sessionStatus`): the effective pending question, plan review,
  approval, or another domain's request. The plugin does not read Session events
  or invent a second queue.
- The item is `attention`, so the panel sorts it above running and finished
  work, and the section appears in the Session icon (the toggle's island) while
  the wait lasts. It disappears when the request settles.
- Reopening an already answered question or plan review shows DSH's read-only
  **review** card; that card is published through the same pending-interaction
  registry but has no request waiting, so the plugin leaves it out.
- The hover card carries the domain detail: the question text for a question or
  plan review, the reason for an approval.
- The item has no stop action and no inline answer form. The existing question
  or approval card in the composer stays the surface that answers it; this
  section only makes the wait visible while the panel is open or collapsed.
- A host without the Session panel service (for example a minimal custom Web
  composition) simply shows nothing; the rest of the plugin keeps working.

## Artifacts shortcut

The Environment section gains an **Artifacts** row
(`power-suite.artifacts-entry`, order **50**, after the native environment rows)
styled with the panel's own row contract (`[data-session-panel-row]`,
`[data-row-part="body"]`).

- The row is shown only when the panel's Session is the Session the root right
  Sidebar is mounted for (the on-screen Session). An embedded ChatView bound to
  another Session — a subagent side chat, for example — hides it, because the
  Sidebar's Files tab would otherwise open the on-screen Session instead.
- Clicking the row opens the right Sidebar's **Files** tab and switches it to the
  **Artifacts** view — the same view the Files-header button opens — then closes
  the panel overlay if it was floating.
- It works whether the Files tab is already mounted or not. With the right
  Sidebar closed, opening the tab reveals the column first.
- The row uses the same open-tray glyph as the Files-header Artifacts action,
  with a 16-unit viewBox whose visible path spans 13 units; that matches the
  native `folder-close` glyph's 12.99-unit width, so the Environment icon column
  stays aligned. The 1 px stroke is non-scaling at every glyph size.
- The row is a shortcut, not a second list: it carries no count and fetches
  nothing itself. The artifacts view keeps its own loading, empty and error
  states, and its **Back**, **Esc** and filter behavior are unchanged.
- A host without the Files page type keeps the row inert rather than failing the
  panel; the row is hidden together with the rest of the Environment section
  when that section is unavailable.

## Requirements

Both entries rely on DSH **0.3.0** Session-panel surfaces
(`conversation.session.panel.environment.row`, the `sessionPanelActivities`
service) and on `uiSession.sessionStatus`; DSH Web 0.3.0 ships them by default.
Neither entry changes Host state, and neither needs a new setting.
