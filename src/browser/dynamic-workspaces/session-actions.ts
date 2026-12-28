/**
 * Browser-side Session creation for the Dynamic Workspaces card.
 *
 * DSH 0.4's `ClientSessions.create` accepts either `workspaceId` or `cwd`, not
 * both: the client normalizes a request carrying both to `workspaceId` alone.
 * To keep the row's folder and Workspace membership, this module creates the
 * Session with the row's `cwd` (and an explicit Workspace preset when one is
 * usable), then asks the Host to attach that exact Session to its Workspace
 * through the public `Workspace.attachSession()` Host API.
 *
 * @module
 */

import { ROUTES, browserRoute } from '../../shared/routes.ts'

/** Request accepted by the browser Session catalog's create face. */
export interface DynamicSessionCreateRequest {
  workspaceId?: string
  cwd?: string
  agentPreset?: string
}

/** The Session-list create face the browser context exposes. */
export interface DynamicSessionParentSessions {
  create?(request: DynamicSessionCreateRequest): Promise<unknown> | unknown
}

/** The parent create face narrowed to its present method. */
type DynamicSessionCreator = DynamicSessionParentSessions & {
  create(request: DynamicSessionCreateRequest): Promise<unknown> | unknown
}

/** One row target: its owning Workspace, its folder, or both. */
export interface DynamicSessionTarget {
  readonly workspaceId: string | null
  readonly cwd: string | null
}

/** The right-Sidebar face used to open a created Session. */
export interface DynamicSessionOpenTarget {
  openSession?(sessionId: string): void
}

/** Dependencies used to create one card-row Session. */
export interface DynamicSessionCreateDeps {
  readonly parentSessions: DynamicSessionParentSessions | null | undefined
  readonly resolveWorkspacePreset: (workspaceId: string) => Promise<string | null>
  readonly attachSession: (sessionId: string, workspaceId: string) => Promise<boolean>
  /** Tell the user that attach failed after the Session was created in its folder. */
  readonly notifyAttachFailed: () => void
}

/** Fetch-shaped function the attach helper accepts. */
type SessionAttachFetch = (
  url: string,
  init: {
    method: string
    credentials: string
    headers: Record<string, string>
    body: string
  }
) => Promise<{ ok: boolean }>

/** Host route attaching a newly created Session to a Workspace. */
export const SESSION_ATTACH_ROUTE = browserRoute(ROUTES.workspaceSessionAttach)

/**
 * Read the Workspace default preset, treating any lookup failure as "no
 * override" so a broken preference never blocks Session creation.
 * @param resolve - preset resolver.
 * @param workspaceId - Workspace identity.
 * @returns usable preset id, or null.
 */
async function usablePreset(
  resolve: (workspaceId: string) => Promise<string | null>,
  workspaceId: string
): Promise<string | null> {
  try {
    const preset = await resolve(workspaceId)
    return typeof preset === 'string' && preset.length > 0 ? preset : null
  } catch {
    return null
  }
}

/** Require the parent create face while keeping its service as the method receiver. */
function requireSessionCreator(parentSessions: DynamicSessionParentSessions | null | undefined): DynamicSessionCreator {
  if (parentSessions === null || parentSessions === undefined || typeof parentSessions.create !== 'function') {
    throw new Error('Session creation is unavailable')
  }
  return parentSessions as DynamicSessionCreator
}

/** Open a created Session, falling back to the Workspace flow when the seat is absent. */
export function openDynamicSession(
  uiWorkspace: DynamicSessionOpenTarget | null | undefined,
  sessionId: string,
  fallback: () => void
): void {
  try {
    if (uiWorkspace !== null && uiWorkspace !== undefined && typeof uiWorkspace.openSession === 'function') {
      uiWorkspace.openSession(sessionId)
      return
    }
  } catch {
    // Fall through to the Workspace flow when opening the created Session fails.
  }
  fallback()
}

/**
 * Ask the plugin Host to attach one Session to one Workspace.
 * @param appUrl - absolute route builder for the current page.
 * @param sessionId - created Session identity.
 * @param workspaceId - target Workspace identity.
 * @param fetchImpl - fetch implementation (tests).
 * @returns whether the Host accepted the attach.
 */
export async function attachSessionToWorkspace(
  appUrl: (relative: string) => string,
  sessionId: string,
  workspaceId: string,
  fetchImpl: SessionAttachFetch = globalThis.fetch as unknown as SessionAttachFetch
): Promise<boolean> {
  try {
    const response = await fetchImpl(appUrl(SESSION_ATTACH_ROUTE), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ sessionId, workspaceId })
    })
    return typeof response?.ok === 'boolean' && response.ok
  } catch {
    return false
  }
}

/** Try the attach twice so a single transient failure does not strand the Session. */
async function attachCreatedSession(
  deps: DynamicSessionCreateDeps,
  sessionId: string,
  workspaceId: string
): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      if (await deps.attachSession(sessionId, workspaceId)) return true
    } catch {
      // Retry once after a rejected request.
    }
  }
  return false
}

/**
 * Create one Session for a card row while preserving its folder and Workspace
 * membership.
 *
 * - Workspace + folder: create with `cwd` (the folder), apply the Workspace
 *   default preset explicitly, then attach the created Session to the
 *   Workspace through the Host route, retrying once. A final failure notifies
 *   the user but still returns the Session id so the caller opens the file work
 *   in its folder.
 * - Workspace only: let the normal Workspace create path pick the Workspace's
 *   main folder and attach it.
 * - Folder only: create in that folder with no Workspace preset.
 *
 * @param deps - Session create, preset lookup and attach services.
 * @param target - row's Workspace and folder.
 * @returns the new Session id.
 */
export async function createDynamicSessionForRow(
  deps: DynamicSessionCreateDeps,
  target: DynamicSessionTarget
): Promise<string> {
  const sessions = requireSessionCreator(deps.parentSessions)
  const { workspaceId, cwd } = target
  if (workspaceId !== null && cwd !== null) {
    const preset = await usablePreset(deps.resolveWorkspacePreset, workspaceId)
    const request: DynamicSessionCreateRequest = { cwd }
    if (preset !== null) request.agentPreset = preset
    const created = await sessions.create(request)
    if (typeof created !== 'string' || created.length === 0) {
      throw new Error('Session creation returned no Session id')
    }
    const attached = await attachCreatedSession(deps, created, workspaceId)
    if (!attached) {
      try {
        deps.notifyAttachFailed()
      } catch {
        // Notification failure must not lose the created same-folder Session.
      }
    }
    return created
  }
  if (workspaceId !== null) {
    const preset = await usablePreset(deps.resolveWorkspacePreset, workspaceId)
    const request: DynamicSessionCreateRequest = { workspaceId }
    if (preset !== null) request.agentPreset = preset
    const created = await sessions.create(request)
    if (typeof created !== 'string' || created.length === 0) {
      throw new Error('Session creation returned no Session id')
    }
    return created
  }
  if (cwd !== null) {
    const created = await sessions.create({ cwd })
    if (typeof created !== 'string' || created.length === 0) {
      throw new Error('Session creation returned no Session id')
    }
    return created
  }
  throw new Error('A Workspace or folder is required to create a Session')
}
