/**
 * One-shot requests to show one Session's artifacts view in the right Sidebar.
 *
 * The Files-header action owns the view's open/close state, so another
 * power-suite surface (the Session panel's Environment row) cannot set it
 * directly. It queues a request here instead; the action mounted for that
 * Session consumes the request and starts its own enter transition. Requests
 * are keyed by Session and expire, so a request whose Files tab never mounts
 * cannot pop the view open much later.
 *
 * @module
 */

/** How long a request waits for the Files-header action to mount and consume it. */
const MAX_REQUEST_AGE_MS = 5_000

/** Expiry deadline per Session with an unconsumed request. */
const pending = new Map<string, number>()

/** Listeners awaiting a new request. */
const listeners = new Set<() => void>()

/**
 * Ask the Files-header action of one Session to show the artifacts view.
 * @param sessionId - Session whose view should open; an empty id is ignored.
 */
export function requestArtifactsView(sessionId: string): void {
  if (sessionId.length === 0) return
  pending.set(sessionId, Date.now() + MAX_REQUEST_AGE_MS)
  for (const listener of [...listeners]) listener()
}

/**
 * Consume one Session's pending request, if it has not expired and the action
 * has not already done so.
 * @param sessionId - Session that is about to show its artifacts view.
 * @returns whether a live request was waiting.
 */
export function takeArtifactsViewRequest(sessionId: string): boolean {
  const expiresAt = pending.get(sessionId)
  if (expiresAt === undefined) return false
  pending.delete(sessionId)
  return Date.now() <= expiresAt
}

/**
 * Watch for new requests. The listener must not consume the request unless it
 * is the action for the matching Session; other watchers may need it.
 * @param listener - callback run after a request is queued.
 * @returns unsubscribe.
 */
export function subscribeArtifactsViewRequests(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
