/**
 * Host half of the suite's `workspace-presets` feature: per-Workspace default
 * agent presets.
 *
 * Two authenticated routes let the Workspace menu read and store one
 * Workspace's override. Browser creation flows name the preset explicitly on
 * the create request; an `agent/created` listener applies the override on the
 * Host only as a best-effort path when the Session's Workspace membership is
 * already recorded at that moment (DSH 0.4 attaches a new Session after
 * `agent/created`, so the Host does not wait or retry).
 *
 * The Host path only replaces a Session recording the deployment default; a
 * Session recording another preset (Creator mode, for example) keeps it. A
 * Workspace without an override follows the global default.
 */

import { type HostContext } from '../../host/context.ts'
import os from 'node:os'
import path from 'node:path'
import { createPresetStore, shouldApplyPreset } from './store.ts'
import { ROUTES } from '../../shared/routes.ts'

/** Route serving one Workspace's stored default preset. */
export const GET_ROUTE = ROUTES.workspacePresetsGet

/** Route storing or clearing one Workspace's default preset. */
export const SET_ROUTE = ROUTES.workspacePresetsSet

/** Request bodies here are one small JSON object; anything larger is hostile. */
const MAX_BODY_BYTES = 64 * 1024

/**
 * The harness home this process uses.
 * @returns {string} absolute harness home.
 */
function harnessHome() {
  const configured = process.env.DSH_HOME
  if (typeof configured === 'string' && configured.length > 0) return configured
  return path.join(os.homedir(), '.dsh')
}

/**
 * Answer with JSON and a no-store policy: the stored value is live state.
 * @param {number} status - HTTP status.
 * @param {unknown} payload - JSON body.
 * @returns {Response} the response.
 */
function sendJson(status: number, payload: unknown) {
  return Response.json(payload, {
    status,
    headers: { 'cache-control': 'no-store' }
  })
}

/** Successful JSON-body decode. */
interface JsonBodySuccess {
  ok: true
  value: Record<string, unknown>
}

/** Typed JSON-body decode failure. */
interface JsonBodyFailure {
  ok: false
  status: number
  code: string
  message: string
}

/**
 * Read one small JSON object request body.
 * @param request - the buffered request.
 * @returns the decoded object or a typed failure.
 */
async function readJsonObject(request: Request): Promise<JsonBodySuccess | JsonBodyFailure> {
  const mediaType = String(request.headers.get('content-type') ?? '')
    .split(';', 1)[0]
    .trim()
    .toLowerCase()
  if (mediaType !== 'application/json') {
    return { ok: false, status: 415, code: 'unsupported-media-type', message: 'content-type must be application/json' }
  }
  const text = await request.text()
  if (text.length > MAX_BODY_BYTES) {
    return { ok: false, status: 413, code: 'too-large', message: 'request body is too large' }
  }
  let value
  try {
    value = JSON.parse(text)
  } catch {
    return { ok: false, status: 400, code: 'bad-request', message: 'request body is not JSON' }
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, status: 400, code: 'bad-request', message: 'request body must be one JSON object' }
  }
  return { ok: true, value: value as Record<string, unknown> }
}

/**
 * Check that a preset id names a currently usable Agent preset.
 * @param {Record<string, unknown>} ctx - Host context carrying the preset registry.
 * @param {string} preset - preset identity from the request.
 * @returns {Promise<{ ok: true } | { ok: false, status: number, code: string, message: string }>} the verdict.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function validatePreset(ctx: HostContext, preset: string): Promise<{ ok: true } | { ok: false; status: number; code: string; message: string }> {
  const presets = await ctx.agentPresets.list()
  const row = presets.find((entry: unknown) => isRecord(entry) && entry.id === preset)
  if (row === undefined) {
    return { ok: false, status: 400, code: 'preset-not-found', message: `No agent preset named "${preset}"` }
  }
  if (row.broken !== undefined) {
    return { ok: false, status: 409, code: 'preset-unavailable', message: `Agent preset "${preset}" cannot compose a Session` }
  }
  return { ok: true }
}

/**
 * `GET /api/workspace-presets.get?workspaceId=<id>` — one Workspace override.
 * @param {Record<string, unknown>} ctx - Host context.
 * @param {Record<string, unknown>} store - preset store.
 * @param {Request} request - authenticated request.
 * @returns {Promise<Response>} the stored preset.
 */
async function handleGet(ctx: HostContext, store: ReturnType<typeof createPresetStore>, request: Request) {
  const url = new URL(request.url)
  const workspaceId = url.searchParams.get('workspaceId')
  if (workspaceId === null || workspaceId.trim().length === 0) {
    return sendJson(400, { code: 'bad-request', message: 'workspaceId is required' })
  }
  if (ctx.workspaceRegistry.get(workspaceId) === undefined) {
    return sendJson(404, { code: 'workspace-not-found', message: 'Workspace not found' })
  }
  const preset = await store.get(workspaceId)
  return sendJson(200, { workspaceId, preset })
}

/**
 * `POST /api/workspace-presets.set` — store or clear one Workspace override.
 * @param {Record<string, unknown>} ctx - Host context.
 * @param {Record<string, unknown>} store - preset store.
 * @param {Request} request - authenticated request.
 * @returns {Promise<Response>} the stored value or a typed failure.
 */
async function handleSet(ctx: HostContext, store: ReturnType<typeof createPresetStore>, request: Request) {
  const body = await readJsonObject(request)
  if (body.ok === false) {
    return sendJson(body.status, { code: body.code, message: body.message })
  }
  const { workspaceId, preset } = body.value
  if (typeof workspaceId !== 'string' || workspaceId.trim().length === 0) {
    return sendJson(400, { code: 'bad-request', message: 'workspaceId must be a non-empty string' })
  }
  if (preset !== null && (typeof preset !== 'string' || preset.length === 0)) {
    return sendJson(400, { code: 'bad-request', message: 'preset must be a non-empty string or null' })
  }
  if (ctx.workspaceRegistry.get(workspaceId) === undefined) {
    return sendJson(404, { code: 'workspace-not-found', message: 'Workspace not found' })
  }
  if (preset !== null) {
    const verdict = await validatePreset(ctx, preset)
    if (verdict.ok === false) {
      return sendJson(verdict.status, { code: verdict.code, message: verdict.message })
    }
  }
  const stored = await store.set(workspaceId, preset)
  return sendJson(200, { workspaceId, preset: stored })
}

/** One `agent/created` payload's session slice. */
interface AgentEvent {
  session?: { id?: string; header?: Record<string, unknown> }
}

/** Whether one agent/created payload carries the session view used by this feature. */
function isAgentEvent(value: unknown): value is AgentEvent {
  if (!isRecord(value)) return false
  const session = value.session
  return session === undefined || session === null || isRecord(session)
}

/**
 * Resolve the Workspace that owns one Session.
 *
 * DSH 0.4 records Workspace membership by Session id; a directory never
 * decides membership. An unattached Session has no confirmed Workspace.
 * @param registry - Host Workspace registry.
 * @param sessionId - Session identity to resolve.
 * @returns the owning Workspace, or undefined when membership is not recorded.
 */
export async function resolveWorkspaceForSession(
  registry: Pick<HostContext['workspaceRegistry'], 'resolveBySession'>,
  sessionId: string
): Promise<{ id: string } | undefined> {
  return registry.resolveBySession(sessionId)
}

/**
 * Apply one Workspace's default preset to a new Session.
 * Host application is best-effort: it only acts when the Session's Workspace
 * membership is already recorded, and re-checks the Agent and turn state after
 * every asynchronous read before selecting a preset.
 * @param ctx - Host context.
 * @param store - Workspace preset store.
 * @param agent - Agent announced by `agent/created`.
 * @param isActive - optional lifetime guard supplied by the plugin installer.
 * @returns true when no further attempt is useful; false when membership is unconfirmed.
 */
export async function applyWorkspaceDefault(
  ctx: HostContext,
  store: ReturnType<typeof createPresetStore>,
  agent: AgentEvent,
  isActive: () => boolean = () => true
): Promise<boolean> {
  const session = agent?.session
  if (session === undefined || session === null) return true
  const header = session.header
  if (header === undefined) return true
  if (header.origin === 'subagent') return true
  if (typeof header.delegationDepth === 'number' && header.delegationDepth > 0) return true
  if (ctx.agents.turnBoundaryOf(session).lastTurn !== 0) return true
  if (!isActive()) return true
  if (typeof session.id !== 'string' || session.id.length === 0) return true
  const workspace = await resolveWorkspaceForSession(ctx.workspaceRegistry, session.id)
  if (!isActive()) return true
  if (workspace === undefined) return false
  const target = await store.get(workspace.id)
  if (!isActive()) return true
  if (target === null) return true
  if (typeof target !== 'string') return true
  const current = ctx.agentPresets.presetForSession(session)
  if (!shouldApplyPreset({ current, globalDefault: ctx.agentPresets.defaultId, target })) return true
  if (ctx.agents.turnBoundaryOf(session).lastTurn !== 0) return true
  if ((ctx.agents.get(session.id) as unknown) !== agent) return true
  await ctx.agentPresets.select(agent, target)
  return true
}

/**
 * Register both routes and the creation-time application.
 * @param {Record<string, unknown>} ctx - Host context.
 * @returns {void}
 */
export function installWorkspacePresets(ctx: HostContext) {
  const store = createPresetStore(harnessHome())
  let disposed = false
  ctx.effect(() => ctx.connection.fetch.register({
    path: GET_ROUTE,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: (request: Request) => handleGet(ctx, store, request)
  }), `power-suite: workspace-presets GET ${GET_ROUTE}`)
  ctx.effect(() => ctx.connection.fetch.register({
    path: SET_ROUTE,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: (request: Request) => handleSet(ctx, store, request)
  }), `power-suite: workspace-presets POST ${SET_ROUTE}`)
  ctx.on('agent/created', async ({ agent }) => {
    try {
      if (isAgentEvent(agent)) await applyWorkspaceDefault(ctx, store, agent, () => !disposed)
    } catch {
      // A Workspace default is a convenience, never a precondition: a refused
      // selection leaves the new Session on the preset it already composed.
    }
  })
  ctx.effect(() => () => { disposed = true }, 'power-suite: workspace-presets lifetime')
}
