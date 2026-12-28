/**
 * Host half of the suite's `prompt-history` feature.
 *
 * One authenticated route serves the complete prompt history of one Session,
 * read from the Session log rather than from the loaded chat window. That is
 * what makes Up recall prompts from turns the browser has not paged in.
 */

import { type HostContext } from '../../host/context.ts'
import { type SessionSearchService } from '../../host/context.ts'
import {
  PROMPT_HISTORY_ROUTE,
  PROMPT_HISTORY_SEARCH_ROUTE,
  collectPromptHistory
} from './history.ts'
import { errorCode, errorMessage } from '../../host/errors.ts'

/**
 * Narrow a parsed JSON value to a plain record.
 * @param value - decoded JSON value.
 * @returns whether it is a non-null, non-array object.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The public wire fields of one cross-Session prompt hit.
 */
interface PromptSearchWireHit {
  sessionId: string
  title?: string
  snippet: string
  highlights: Array<{ start: number, end: number }>
  seq?: number
  time?: number
}

/**
 * Turn one Session search hit into the route's wire shape.
 *
 * Only prompt-field hits are accepted: this route backs the prompt-history
 * surfaces and must not return matches from titles, answers, or tool output.
 * @param value - provider hit.
 * @returns wire hit, or null for a malformed or non-prompt hit.
 */
function promptHitOf(value: unknown): PromptSearchWireHit | null {
  if (!isRecord(value)) return null
  const sessionId = typeof value.sessionId === 'string' ? value.sessionId : ''
  if (sessionId.length === 0) return null
  const match = isRecord(value.match) ? value.match : null
  if (match === null || match.field !== 'prompt') return null
  const snippet = typeof match.snippet === 'string' ? match.snippet : ''
  if (snippet.length === 0) return null
  const highlights: Array<{ start: number, end: number }> = []
  for (const raw of Array.isArray(match.highlights) ? match.highlights : []) {
    if (!isRecord(raw)) continue
    if (typeof raw.start !== 'number' || typeof raw.end !== 'number') continue
    if (!Number.isFinite(raw.start) || !Number.isFinite(raw.end)) continue
    const start = Math.max(0, Math.min(snippet.length, Math.floor(raw.start)))
    const end = Math.max(0, Math.min(snippet.length, Math.floor(raw.end)))
    if (start < end) highlights.push({ start, end })
  }
  const hit: PromptSearchWireHit = { sessionId, snippet, highlights }
  if (typeof value.title === 'string' && value.title.length > 0) hit.title = value.title
  if (typeof match.seq === 'number' && Number.isFinite(match.seq)) hit.seq = match.seq
  if (typeof match.time === 'number' && Number.isFinite(match.time)) hit.time = match.time
  return hit
}

/**
 * Answer with JSON and a no-store policy: the history grows with the log.
 * @param {number} status - HTTP status.
 * @param {unknown} payload - JSON body.
 * @returns {Response} the response.
 */
function sendJson(status: number, payload: unknown) {
  return Response.json(payload, { status, headers: { 'cache-control': 'no-store' } })
}

/**
 * `GET /api/prompt-history.list?sessionId=<id>` — one Session's sent prompts.
 * @param {Record<string, unknown>} ctx - Host context carrying Session query.
 * @param {Request} request - authenticated request.
 * @returns {Promise<Response>} the prompt list or a typed failure.
 */
async function handleList(ctx: HostContext, request: Request) {
  const url = new URL(request.url)
  const sessionId = url.searchParams.get('sessionId')
  if (sessionId === null || sessionId.trim().length === 0) {
    return sendJson(400, { code: 'bad-request', message: 'sessionId is required' })
  }
  let snapshot
  try {
    snapshot = await ctx.sessionQuery.readSession(sessionId)
  } catch (error: unknown) {
    const code = errorCode(error)
    if (code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
      return sendJson(404, { code: 'session-not-found', message: 'Session not found' })
    }
    return sendJson(500, {
      code: 'history-failed',
      message: errorMessage(error) ?? 'Prompt history unavailable'
    })
  }
  return sendJson(200, { sessionId, prompts: collectPromptHistory(snapshot.events) })
}

/**
 * `GET /api/prompt-history.search?query=<text>` — search user prompts across
 * every stored Session through the optional Session search service.
 *
 * Only the `prompt` field is requested, so results match the prompt-history
 * surfaces' single-Session rule that only real user messages count.
 * @param {Record<string, unknown>} ctx - Host context carrying the search service.
 * @param {Request} request - authenticated request.
 * @returns {Promise<Response>} highlighted hits, or `available: false` when no
 *   enabled search provider is mounted.
 */
async function handleSearch(ctx: HostContext, request: Request) {
  const url = new URL(request.url)
  const query = (url.searchParams.get('query') ?? '').trim()
  if (query.length === 0) {
    return sendJson(400, { code: 'bad-request', message: 'query is required' })
  }
  const service = ctx.get('sessionSearch') as SessionSearchService | undefined
  const unavailable = () => sendJson(200, {
    available: false,
    items: [],
    hasMore: false,
    complete: false
  })
  if (service === undefined) return unavailable()
  try {
    if (service.capabilities().enabled !== true) return unavailable()
    const result = await service.search({ query, fields: ['prompt'] }, { signal: request.signal })
    const items: PromptSearchWireHit[] = []
    for (const raw of Array.isArray(result.items) ? result.items : []) {
      const hit = promptHitOf(raw)
      if (hit !== null) items.push(hit)
    }
    return sendJson(200, {
      available: true,
      items,
      hasMore: result.hasMore === true,
      complete: result.complete === true
    })
  } catch (error: unknown) {
    if (request.signal.aborted || errorCode(error) === 'SESSION_SEARCH_ABORTED') {
      return sendJson(499, { code: 'aborted', message: 'request aborted' })
    }
    const code = errorCode(error)
    if (code === 'SESSION_SEARCH_DISABLED' || code === 'SESSION_SEARCH_SOURCE_UNAVAILABLE' || code === 'SESSION_SEARCH_CLOSED') {
      return sendJson(503, {
        code: 'search-unavailable',
        message: errorMessage(error) ?? 'Session search is unavailable'
      })
    }
    if (code === 'SESSION_SEARCH_INVALID_QUERY' || code === 'SESSION_SEARCH_INVALID_FILTER' || code === 'SESSION_SEARCH_INVALID_LIMIT') {
      return sendJson(400, {
        code: 'bad-request',
        message: errorMessage(error) ?? 'Invalid search request'
      })
    }
    return sendJson(500, {
      code: 'search-failed',
      message: errorMessage(error) ?? 'Prompt search failed'
    })
  }
}

/**
 * Register the history route inside Connection's authentication fence.
 * @param {Record<string, unknown>} ctx - Host context.
 * @returns {void}
 */
export function installPromptHistory(ctx: HostContext) {
  ctx.effect(() => ctx.connection.fetch.register({
    path: PROMPT_HISTORY_ROUTE,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: (request: Request) => handleList(ctx, request)
  }), `power-suite: prompt-history GET ${PROMPT_HISTORY_ROUTE}`)
  ctx.effect(() => ctx.connection.fetch.register({
    path: PROMPT_HISTORY_SEARCH_ROUTE,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: (request: Request) => handleSearch(ctx, request)
  }), `power-suite: prompt-history search GET ${PROMPT_HISTORY_SEARCH_ROUTE}`)
}
