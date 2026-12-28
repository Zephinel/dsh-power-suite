/**
 * Browser-side contract and pure helpers for cross-Session prompt search.
 *
 * The Host route searches user prompts only and returns highlighted excerpts.
 * These helpers fetch that route, normalize its payload, and split a snippet
 * into matched and unmatched UTF-16 segments for the prompt-history search
 * card.
 *
 * @module
 */

import { ROUTES, browserRoute } from '../../shared/routes.ts'

/** Half-open UTF-16 code-unit highlight interval inside one snippet. */
export interface PromptHistoryHighlightSpan {
  readonly start: number
  readonly end: number
}

/** One Session hit from the Host prompt search route. */
export interface PromptHistorySearchHit {
  sessionId: string
  title?: string
  snippet: string
  highlights: readonly PromptHistoryHighlightSpan[]
  seq?: number
  time?: number
}

/** Outcome of one prompt search request. */
export type PromptHistorySearchStatus = 'ready' | 'unavailable' | 'error'

/** Normalized result the browser surface renders. */
export interface PromptHistorySearchResult {
  status: PromptHistorySearchStatus
  items: readonly PromptHistorySearchHit[]
  hasMore: boolean
  complete: boolean
}

/** Browser state of one search request, keyed by its trimmed query. */
export type PromptHistorySearchStateStatus = 'idle' | 'loading' | PromptHistorySearchStatus

/** State shown by the search card for one live query. */
export interface PromptHistorySearchState {
  /** Trimmed query this state belongs to. */
  query: string
  status: PromptHistorySearchStateStatus
  items: readonly PromptHistorySearchHit[]
  hasMore: boolean
  complete: boolean
}

/** Initial state before any cross-Session search starts. */
export function idlePromptHistorySearch(): PromptHistorySearchState {
  return { query: '', status: 'idle', items: [], hasMore: false, complete: false }
}

/** Loading state for one query; previous hits never survive a query change. */
export function loadingPromptHistorySearch(query: string): PromptHistorySearchState {
  return { query, status: 'loading', items: [], hasMore: false, complete: false }
}

/** Settle one query's state from a Host response. */
export function settledPromptHistorySearch(
  query: string,
  result: PromptHistorySearchResult
): PromptHistorySearchState {
  const ready = result.status === 'ready'
  return {
    query,
    status: result.status,
    items: ready ? result.items : [],
    hasMore: ready && result.hasMore,
    complete: ready && result.complete
  }
}

/** Settle one query's state as a failed request. */
export function failedPromptHistorySearch(query: string): PromptHistorySearchState {
  return { query, status: 'error', items: [], hasMore: false, complete: false }
}

/**
 * State the card may render for the live query.
 *
 * A state left over from an older query is never shown as results: while the
 * debounce or request for the live query is pending it reads as loading with
 * no clickable hits.
 */
export function visiblePromptHistorySearch(
  state: PromptHistorySearchState,
  query: string
): PromptHistorySearchState {
  if (query.length === 0) return state.query === '' ? state : idlePromptHistorySearch()
  return state.query === query ? state : loadingPromptHistorySearch(query)
}

/**
 * Query to send to the Host, or null when the local-only path must run.
 * The checkbox defaults off; only an open card with the all-Sessions mode on
 * and a non-empty query issues a Host search.
 */
export function promptHistorySearchRequest(
  searchOpen: boolean,
  allSessions: boolean,
  query: string
): string | null {
  const text = query.trim()
  return searchOpen && allSessions && text.length > 0 ? text : null
}

/** One contiguous piece of a snippet, either matched or unmatched. */
export interface PromptHistorySnippetSegment {
  text: string
  hit: boolean
}

/**
 * Narrow an unknown value to a plain record.
 * @param value - decoded JSON value.
 * @returns whether it is a non-null, non-array object.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Read an optional finite number.
 * @param value - candidate value.
 * @returns the number, or undefined when it is not a finite number.
 */
function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * Split a snippet into matched and unmatched segments for safe rendering.
 *
 * Host highlight spans are half-open UTF-16 intervals. Invalid, empty,
 * out-of-range, unsorted, or overlapping spans are tolerated: valid spans are
 * clamped to the snippet and overlapping spans are merged without changing
 * the snippet text.
 * @param snippet - plain-text excerpt from the search index.
 * @param highlights - Host highlight intervals.
 * @returns ordered segments whose texts concatenate to `snippet`.
 */
export function highlightPromptSnippet(
  snippet: string,
  highlights: unknown
): PromptHistorySnippetSegment[] {
  if (snippet.length === 0) return []
  const spans: Array<{ start: number, end: number }> = []
  for (const raw of Array.isArray(highlights) ? highlights : []) {
    if (!isRecord(raw)) continue
    const start = finiteNumber(raw.start)
    const end = finiteNumber(raw.end)
    if (start === undefined || end === undefined) continue
    const from = Math.max(0, Math.min(snippet.length, Math.floor(start)))
    const to = Math.max(0, Math.min(snippet.length, Math.floor(end)))
    if (from < to) spans.push({ start: from, end: to })
  }
  spans.sort((left, right) => left.start - right.start || left.end - right.end)
  const merged: Array<{ start: number, end: number }> = []
  for (const span of spans) {
    const last = merged[merged.length - 1]
    if (last !== undefined && span.start <= last.end) {
      if (span.end > last.end) last.end = span.end
    } else {
      merged.push({ ...span })
    }
  }
  const segments: PromptHistorySnippetSegment[] = []
  let cursor = 0
  for (const span of merged) {
    if (span.start > cursor) segments.push({ text: snippet.slice(cursor, span.start), hit: false })
    segments.push({ text: snippet.slice(span.start, span.end), hit: true })
    cursor = span.end
  }
  if (cursor < snippet.length) segments.push({ text: snippet.slice(cursor), hit: false })
  return segments
}

/**
 * Read one Host hit, dropping entries that cannot be rendered.
 * @param value - decoded Host item.
 * @returns normalized hit, or null for a malformed entry.
 */
function readHit(value: unknown): PromptHistorySearchHit | null {
  if (!isRecord(value)) return null
  if (typeof value.sessionId !== 'string' || value.sessionId.length === 0) return null
  if (typeof value.snippet !== 'string') return null
  const highlights: PromptHistoryHighlightSpan[] = []
  for (const raw of Array.isArray(value.highlights) ? value.highlights : []) {
    if (!isRecord(raw)) continue
    const start = finiteNumber(raw.start)
    const end = finiteNumber(raw.end)
    if (start !== undefined && end !== undefined) highlights.push({ start, end })
  }
  const hit: PromptHistorySearchHit = {
    sessionId: value.sessionId,
    snippet: value.snippet,
    highlights
  }
  if (typeof value.title === 'string' && value.title.length > 0) hit.title = value.title
  const seq = finiteNumber(value.seq)
  if (seq !== undefined) hit.seq = seq
  const time = finiteNumber(value.time)
  if (time !== undefined) hit.time = time
  return hit
}

/**
 * Build one empty or unavailable result.
 * @param status - outcome status.
 * @returns an empty normalized result.
 */
function emptyResult(status: PromptHistorySearchStatus): PromptHistorySearchResult {
  return { status, items: [], hasMore: false, complete: false }
}

/**
 * Search every Session's user prompts through the Host route.
 * @param appUrl - resolves a Host route against the GUI origin.
 * @param query - search text.
 * @param signal - optional cancellation signal.
 * @returns normalized results; provider failures become status instead of throwing.
 */
export async function searchPromptHistory(
  appUrl: (relative: string) => string,
  query: string,
  signal?: AbortSignal
): Promise<PromptHistorySearchResult> {
  const target = `${appUrl(browserRoute(ROUTES.promptHistorySearch))}?query=${encodeURIComponent(query)}`
  try {
    const response = await fetch(target, {
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
      signal
    })
    if (!response.ok) {
      let code: string | undefined
      try {
        const payload: unknown = await response.json()
        if (isRecord(payload) && typeof payload.code === 'string') code = payload.code
      } catch {
        code = undefined
      }
      return emptyResult(code === 'search-unavailable' ? 'unavailable' : 'error')
    }
    const payload: unknown = await response.json()
    if (!isRecord(payload)) return emptyResult('error')
    if (payload.available !== true) return emptyResult('unavailable')
    const items: PromptHistorySearchHit[] = []
    for (const raw of Array.isArray(payload.items) ? payload.items : []) {
      const hit = readHit(raw)
      if (hit !== null) items.push(hit)
    }
    return {
      status: 'ready',
      items,
      hasMore: payload.hasMore === true,
      complete: payload.complete === true
    }
  } catch (error) {
    if (signal?.aborted) throw error
    return emptyResult('error')
  }
}
