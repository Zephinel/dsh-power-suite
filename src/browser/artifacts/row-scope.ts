/**
 * Whether the Session panel's Environment Artifacts row belongs to the Session
 * the right Sidebar is mounted for.
 *
 * `sidebarRight.openTab('files')` acts on the on-screen Session. A Session
 * panel rendered inside an embedded ChatView bound to another Session (for
 * example a subagent side chat) would open the on-screen Session's Files tab
 * instead of its own, so that panel must not show the row at all.
 *
 * @module
 */

/**
 * Decide whether the Environment Artifacts row may render for one Session.
 * @param sessionId - Session that owns the Session panel row.
 * @param mountedSessionId - the `sidebarRight.mounted` snapshot value
 *   (`null` when no Session is on screen); `undefined` only when the host has
 *   no such snapshot, in which case the row keeps its previous behavior.
 * @returns whether this Session is the right Sidebar's Session.
 */
export function artifactsRowIsForSidebar(
  sessionId: string | undefined,
  mountedSessionId: string | null | undefined
): boolean {
  if (typeof sessionId !== 'string' || sessionId.length === 0) return false
  if (mountedSessionId === undefined) return true
  return mountedSessionId === sessionId
}
