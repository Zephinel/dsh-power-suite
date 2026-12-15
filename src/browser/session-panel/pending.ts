/**
 * Pure projection of one Session's pending interaction into Session-panel
 * activity items.
 *
 * `uiSession.sessionStatus` already carries the effective request that waits
 * for the user (a question, a plan review, an approval, or another domain's
 * request). The Session panel's activity list is the right place to surface
 * that wait: one `attention` item whose detail line explains what the request
 * is about.
 *
 * @module
 */

/** Locale-bound translate seat the activity copy reads. */
export interface PendingActivityTranslate {
  (key: string, params?: Record<string, unknown>): string
}

/** Details row DSH renders in the item's hover card. */
export interface PendingActivityDetails {
  readonly description?: readonly string[]
}

/** One item our activity reports to the Session panel. */
export interface PendingActivityItem {
  readonly id: string
  readonly status: 'attention'
  readonly text: string
  readonly details?: PendingActivityDetails
}

/** Resolve a Host-supplied localized text value in the active locale. */
export type PendingTextResolver = (text: unknown) => string | undefined

/** One Map entry's value as a loose record, or undefined. */
function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : undefined
}

/** Strings from an array of question-like records, dropping empty entries. */
function questionLines(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const lines: string[] = []
  for (const entry of value) {
    const question = recordOf(entry)?.question
    if (typeof question === 'string' && question.trim().length > 0) lines.push(question)
  }
  return lines
}

/** Build one attention item, adding hover detail only when there is some. */
function attentionItem(id: string, text: string, lines: readonly string[]): PendingActivityItem {
  const item: PendingActivityItem = { id, status: 'attention', text }
  return lines.length === 0 ? item : { ...item, details: { description: lines } }
}

/**
 * Build the activity items for the request that is currently waiting on the user.
 * @param statuses - Session status table from `uiSession.sessionStatus`.
 * @param sessionId - Session whose panel observes this activity.
 * @param t - locale seat bound to the pending-input namespace.
 * @param resolveText - optional resolver for a Host-localized approval reason.
 * @returns one attention item while a request is pending, otherwise none.
 */
export function pendingActivityItems(
  statuses: ReadonlyMap<string, unknown> | undefined,
  sessionId: string,
  t: PendingActivityTranslate,
  resolveText?: PendingTextResolver
): readonly PendingActivityItem[] {
  if (statuses === undefined) return []
  const status = recordOf(statuses.get(sessionId))
  const pending = recordOf(status?.pendingInteraction)
  if (pending === undefined) return []
  // A reopened read-only question/plan-review card is published through the
  // same pending-interaction registry but nothing is waiting for the user.
  if (pending.review !== undefined && pending.review !== null) return []

  const kind = typeof pending.kind === 'string' ? pending.kind : ''
  const rawKey = typeof pending.key === 'string' && pending.key.length > 0 ? pending.key : undefined
  const id = `pending:${rawKey ?? (kind.length > 0 ? kind : 'request')}`
  if (kind === 'question' || kind === 'plan-review') {
    return [attentionItem(
      id,
      t(kind === 'question' ? 'pending.question' : 'pending.planReview'),
      questionLines(pending.questions)
    )]
  }
  if (kind === 'approval') {
    const tool = typeof pending.toolName === 'string' && pending.toolName.length > 0 ? pending.toolName : ''
    const display = typeof resolveText === 'function' ? resolveText(pending.displayReason) : undefined
    const reason = typeof pending.reason === 'string' && pending.reason.trim().length > 0 ? pending.reason : undefined
    const detail = display !== undefined && display.length > 0 ? display : reason
    return [attentionItem(id, t('pending.approval', { tool }), detail === undefined ? [] : [detail])]
  }
  return [attentionItem(id, t('pending.other'), [])]
}
