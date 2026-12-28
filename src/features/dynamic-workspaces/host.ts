/**
 * Host half of the suite's `dynamic-workspaces` feature.
 *
 * One authenticated route attaches an already created Session to a Workspace
 * through the public `Workspace.attachSession()` API. The browser creates the
 * Session with its row's `cwd` through `ctx.sessions.create`, then calls this
 * route so the Session keeps both its folder and its Workspace membership on
 * DSH 0.4 (where `session.create` accepts only one of `workspaceId` and `cwd`).
 */

import { type HostContext } from '../../host/context.ts'
import { errorCode, errorMessage } from '../../host/errors.ts'
import { ROUTES } from '../../shared/routes.ts'

/** Authenticated route attaching a Session to a Workspace. */
export const ATTACH_ROUTE = ROUTES.workspaceSessionAttach

/** Request bodies here are one small JSON object; anything larger is hostile. */
const MAX_BODY_BYTES = 64 * 1024

/** Answer with JSON and a no-store policy. */
function sendJson(status: number, payload: unknown) {
  return Response.json(payload, {
    status,
    headers: { 'cache-control': 'no-store' }
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Read a request body without buffering more than the route's byte cap. */
async function readBodyWithinLimit(request: Request, maxBytes: number): Promise<Uint8Array | null> {
  const contentLength = request.headers.get('content-length')
  if (contentLength !== null && /^\d+$/.test(contentLength)) {
    const declared = Number(contentLength)
    if (!Number.isSafeInteger(declared) || declared > maxBytes) return null
  }
  const body = request.body
  if (body === null) return new Uint8Array(0)
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value === undefined) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        return null
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

/** Parse the small JSON body used by the attach route. */
async function readJsonObject(request: Request): Promise<
  | { ok: true, value: Record<string, unknown> }
  | { ok: false, status: number, code: string, message: string }
> {
  const mediaType = String(request.headers.get('content-type') ?? '')
    .split(';', 1)[0]
    .trim()
    .toLowerCase()
  if (mediaType !== 'application/json') {
    return { ok: false, status: 415, code: 'unsupported-media-type', message: 'content-type must be application/json' }
  }
  let bodyBytes
  try {
    bodyBytes = await readBodyWithinLimit(request, MAX_BODY_BYTES)
  } catch {
    return { ok: false, status: 400, code: 'bad-request', message: 'request body could not be read' }
  }
  if (bodyBytes === null) {
    return { ok: false, status: 413, code: 'too-large', message: 'request body is too large' }
  }
  const text = new TextDecoder().decode(bodyBytes)
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return { ok: false, status: 400, code: 'bad-request', message: 'request body is not JSON' }
  }
  if (!isRecord(value)) {
    return { ok: false, status: 400, code: 'bad-request', message: 'request body must be one JSON object' }
  }
  return { ok: true, value }
}

/** The Workspace attach member this route reads. */
interface AttachableWorkspace {
  attachSession?(sessionId: string): Promise<void>
}

/**
 * `POST /api/power-suite.session-attach` — attach one Session to one
 * Workspace.
 * @param ctx - Host context.
 * @param request - authenticated request.
 * @returns JSON acknowledgement or a typed failure.
 */
export async function handleAttach(ctx: HostContext, request: Request) {
  const body = await readJsonObject(request)
  if (body.ok === false) return sendJson(body.status, { code: body.code, message: body.message })
  const sessionId = typeof body.value.sessionId === 'string' ? body.value.sessionId.trim() : ''
  const workspaceId = typeof body.value.workspaceId === 'string' ? body.value.workspaceId.trim() : ''
  if (sessionId.length === 0) return sendJson(400, { code: 'bad-request', message: 'sessionId is required' })
  if (workspaceId.length === 0) return sendJson(400, { code: 'bad-request', message: 'workspaceId is required' })
  const workspace = ctx.workspaceRegistry.get(workspaceId) as AttachableWorkspace | null | undefined
  if (workspace === undefined || workspace === null) {
    return sendJson(404, { code: 'workspace-not-found', message: 'Workspace not found' })
  }
  if (typeof workspace.attachSession !== 'function') {
    return sendJson(503, { code: 'attach-unavailable', message: 'Workspace attachment is unavailable' })
  }
  try {
    await ctx.sessionQuery.readSession(sessionId)
  } catch (error: unknown) {
    const code = errorCode(error)
    if (code === 'SESSION_QUERY_SESSION_NOT_FOUND' || code === 'session/not-found') {
      return sendJson(404, { code: 'session-not-found', message: 'Session not found' })
    }
    return sendJson(500, { code: 'attach-failed', message: errorMessage(error) ?? 'Could not read the Session' })
  }
  try {
    await workspace.attachSession(sessionId)
  } catch (error: unknown) {
    const code = errorCode(error)
    if (code === 'WORKSPACE_SESSION_OWNED') {
      return sendJson(409, { code: 'session-owned', message: 'The Session belongs to another Workspace' })
    }
    if (code === 'SESSION_QUERY_SESSION_NOT_FOUND' || code === 'session/not-found') {
      return sendJson(404, { code: 'session-not-found', message: 'Session not found' })
    }
    return sendJson(500, { code: 'attach-failed', message: errorMessage(error) ?? 'Could not attach the Session' })
  }
  return sendJson(200, { sessionId, workspaceId })
}

/**
 * Register the attach route inside Connection's authentication fence.
 * @param ctx - Host context.
 * @returns void
 */
export function installDynamicWorkspacesHost(ctx: HostContext): void {
  ctx.effect(() => ctx.connection.fetch.register({
    path: ATTACH_ROUTE,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: (request: Request) => handleAttach(ctx, request)
  }), `power-suite: dynamic-workspaces attach POST ${ATTACH_ROUTE}`)
}
