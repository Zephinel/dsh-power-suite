/**
 * Host half of the suite's `session-artifacts` feature.
 *
 * Three authenticated exact Fetch routes, mounted on Connection's shared API
 * channel so the browser reaches them with the same cookie every other route
 * uses:
 *
 * - `GET /api/session-artifacts.list?sessionId=<id>` folds that Session's raw
 *   log into the files it created or delivered plus the attachments the user
 *   provided, with current size and existence.
 * - `GET|HEAD /api/session-artifacts.raw?path=<absolute path>&disposition=inline|attachment&name=<filename>`
 *   serves one workspace artifact's bytes. This is the LAN-reachable URL behind
 *   the panel's Open, Download, and Copy-link actions.
 * - `GET|HEAD /api/session-artifacts.attachment?attachmentId=<id>&bytes=<n>&mediaType=<mime>&width=<n>&height=<n>&name=<filename>&disposition=inline|attachment`
 *   serves one user-provided attachment's verified bytes through the durable
 *   attachment store. The image parameters (`mediaType`, `bytes`, `width`,
 *   `height`) let the store verify the object against the exact reference the
 *   Session log recorded.
 *
 * Requests only admit the owner Peer (Connection's fence), so neither route
 * adds authority beyond the Session APIs the same browser can already call.
 */

import { type FsTarget, type HostContext, type SessionSnapshot } from '../../host/context.ts'
import type { ArtifactRow, AttachmentRow } from './artifact-index.ts'
import { isAttachmentRow } from './artifact-index.ts'
import { Buffer } from 'node:buffer'
import { errorCode, errorMessage } from '../../host/errors.ts'
import {
  ATTACHMENT_ROUTE,
  LIST_ROUTE,
  PREVIEW_ROUTE,
  RAW_ROUTE,
  artifactContentSecurityPolicy,
  artifactKind,
  artifactPathBasename,
  contentDisposition,
  foldArtifacts,
  foldUserAttachments,
  isPosixAbsolutePath,
  isWindowsAbsolutePath,
  previewKindOf,
  sortArtifactsNewestFirst
} from './artifact-index.ts'

/** The suite entry supplies the services this feature registers against. */

/** Largest artifact this route buffers into one response. */
const MAX_RAW_BYTES = 64 * 1024 * 1024

/** Largest text window a hover preview reads. */
const PREVIEW_TEXT_BYTES = 16 * 1024

/** Image media types served through the attachment store's verified read. */
const IMAGE_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

/**
 * The attachment capability, when this composition provides it.
 *
 * The suite stays loadable in a composition without durable attachments:
 * provided rows are then omitted instead of breaking the entry's dependencies.
 * @param {Record<string, unknown>} ctx - Host context.
 * @returns {Record<string, unknown> | null} the attachment service, or null.
 */
interface AttachmentService {
  readImage(ref: Record<string, unknown>, signal: AbortSignal): Promise<{ data: Uint8Array, ref: { mediaType: string } }>
  readFileStream(ref: unknown, signal: AbortSignal): AsyncIterable<Uint8Array>
  imageHostPath(ref: unknown): unknown
  fileHostPath(ref: unknown): unknown
}

function attachmentCapability(ctx: HostContext): AttachmentService | null {
  try {
    return (ctx.get('attachments') ?? null) as AttachmentService | null
  } catch {
    return null
  }
}

/** One execution host authorized for a Session's workspace files. */
type WorkspaceFileHost =
  | { readonly kind: 'local' }
  | { readonly kind: 'exec-host', readonly id: string }

/** The Session's authorized workspace roots, resolved through workspaceFiles.scopeOf(). */
interface WorkspaceFileScope {
  readonly sessionId: string
  readonly roots: readonly { readonly host: WorkspaceFileHost }[]
}

/** Target host and absolute path as workspaceFiles addresses them. */
interface WorkspaceLocation {
  readonly hostId?: string
  readonly path: string
}

/** Identity and size of one file reported by workspaceFiles.stat(). */
interface WorkspaceFileStat {
  readonly absolutePath: string
  readonly version: string
  readonly bytes?: number
}

/** A byte window returned by workspaceFiles.readBytes(). */
interface WorkspaceFileBytes {
  readonly data: Uint8Array
  readonly bytes?: number
}

/**
 * The workspace-file capability, when this composition provides it.
 *
 * Files of a Session running on an execution host are only reachable through
 * this service: local ctx.fs has neither the remote host nor the Session's
 * authorization scope. Older compositions without the service keep the local
 * fallback, but a request naming a hostId is refused rather than read locally.
 */
interface WorkspaceFilesService {
  scopeOf(sessionId: string, signal?: AbortSignal): Promise<WorkspaceFileScope | undefined>
  stat(scope: WorkspaceFileScope, location: WorkspaceLocation, signal: AbortSignal): Promise<WorkspaceFileStat>
  readBytes(
    scope: WorkspaceFileScope,
    location: WorkspaceLocation,
    options: { range?: { offset?: number, length?: number } },
    signal: AbortSignal
  ): Promise<WorkspaceFileBytes>
}

function workspaceFilesCapability(ctx: HostContext): WorkspaceFilesService | null {
  try {
    return (ctx.get('workspaceFiles') ?? null) as WorkspaceFilesService | null
  } catch {
    return null
  }
}

/** Where one workspace artifact is read from. */
type ArtifactFileAccess =
  | { readonly kind: 'local' }
  | {
    readonly kind: 'workspace'
    readonly service: WorkspaceFilesService
    readonly scope: WorkspaceFileScope
    /** null selects the local host, omitted from WorkspaceLocation. */
    readonly hostId: string | null
  }

/** Current local target or remote metadata for one artifact. */
interface ArtifactFileStat {
  readonly size?: number
  readonly target?: FsTarget
}

/**
 * Read one non-negative integer query parameter.
 * @param {URL} url - request URL.
 * @param {string} parameter - query parameter name.
 * @param {number} minimum - smallest accepted value.
 * @returns {number | null} the parsed value, or null when absent or malformed.
 */
function queryInteger(url: URL, parameter: string, minimum: number) {
  const raw = url.searchParams.get(parameter)
  if (raw === null || !/^\d+$/.test(raw)) return null
  const value = Number(raw)
  return Number.isSafeInteger(value) && value >= minimum ? value : null
}

/**
 * Media type implied by an object's magic bytes.
 *
 * The attachment store verifies image bytes against the recorded reference, so
 * this only decides the response type of a generic file whose name may not
 * describe its actual content.
 * @param {Uint8Array} bytes - object bytes.
 * @returns {string | null} the detected media type, if recognized.
 */
function sniffMediaType(bytes: Uint8Array) {
  if (bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (bytes.length >= 6 &&
    bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return 'image/gif'
  }
  if (bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return 'image/webp'
  }
  if (bytes.length >= 5 &&
    bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d) {
    return 'application/pdf'
  }
  return null
}

/**
 * Map one attachment-store failure to a typed route response.
 * @param {Request} request - the request, for abort detection.
 * @param {unknown} error - the caught failure.
 * @returns {Response} the response.
 */
function attachmentFailure(request: Request, error: unknown) {
  if (request.signal.aborted) return sendJson(499, { code: 'aborted', message: 'request aborted' })
  const code = errorCode(error)
  if (code === 'INVALID_ATTACHMENT_REF') {
    return sendJson(400, { code: 'bad-request', message: 'Invalid attachment reference' })
  }
  if (code === 'ATTACHMENT_NOT_FOUND' || code === 'ATTACHMENT_CORRUPT') {
    return sendJson(404, { code: 'not-found', message: 'Attachment not available' })
  }
  return sendJson(500, { code: 'attachment-unavailable', message: 'Attachment unavailable' })
}

/**
 * Read one verbatim stored file through the attachment store's verified stream.
 * @param {Record<string, unknown>} attachments - attachment service.
 * @param {Record<string, unknown>} ref - durable file reference.
 * @param {AbortSignal} signal - request cancellation.
 * @returns {Promise<Uint8Array>} the verified bytes.
 */
async function readAttachmentFile(attachments: AttachmentService, ref: unknown, signal: AbortSignal) {
  const chunks = []
  let total = 0
  for await (const chunk of attachments.readFileStream(ref, signal)) {
    total += chunk.byteLength
    if (total > MAX_RAW_BYTES) {
      const error = new Error('Attachment exceeds the response limit') as Error & { code: string }
      error.code = 'FS_TOO_LARGE'
      throw error
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, total)
}

/**
 * Answer with JSON and a no-store policy: both routes report live facts.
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

/** Build one coded failure the route-level mapper understands. */
function artifactError(code: string, message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string }
  error.code = code
  return error
}

/** Whether a path is absolute on either the local or a remote host's path syntax. */
function isArtifactAbsolutePath(value: string) {
  return isPosixAbsolutePath(value) || isWindowsAbsolutePath(value)
}

/** Map one workspaceFiles failure to a typed route response. */
function artifactFailureResponse(
  request: Request,
  error: unknown,
  fallback: { status: number, code: string, message: string, expose?: boolean }
) {
  if (request.signal.aborted) return sendJson(499, { code: 'aborted', message: 'request aborted' })
  const code = errorCode(error)
  if (code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
    return sendJson(404, { code: 'session-not-found', message: 'Session not found' })
  }
  if (code === 'workspace-file/host-not-authorized') {
    return sendJson(403, { code: 'host-not-authorized', message: 'Execution host is not authorized for this Session' })
  }
  if (code === 'workspace-file/host-unavailable') {
    return sendJson(503, { code: 'host-unavailable', message: 'Session execution host is unavailable' })
  }
  if (code === 'workspace-file/not-found') {
    return sendJson(404, { code: 'not-found', message: 'Artifact not available' })
  }
  if (code === 'workspace-file/not-regular-file') {
    return sendJson(400, { code: 'not-regular-file', message: 'Artifact is not a regular file' })
  }
  if (code === 'workspace-file/too-large' || code === 'FS_TOO_LARGE') {
    return sendJson(413, { code: 'too-large', message: 'Artifact exceeds the accepted size limit' })
  }
  if (code === 'gateway/bad-request') {
    return sendJson(400, { code: 'bad-request', message: errorMessage(error) ?? 'Invalid file request' })
  }
  return sendJson(fallback.status, {
    code: fallback.code,
    message: fallback.expose === true ? (errorMessage(error) ?? fallback.message) : fallback.message
  })
}

/** Parse an optional hostId, rejecting the empty/NUL forms the Host service refuses. */
function readRequestedHostId(url: URL): { value: string | null } | null {
  const raw = url.searchParams.get('hostId')
  if (raw === null) return { value: null }
  if (raw.trim().length === 0 || raw.includes('\u0000')) return null
  return { value: raw }
}

/** Select the host a workspaceFiles location must name from the authorized roots. */
function selectArtifactHostId(scope: WorkspaceFileScope, requestedHostId: string | null): string | null {
  if (requestedHostId !== null) {
    const matched = scope.roots.some((root) =>
      root.host.kind === 'exec-host' && root.host.id === requestedHostId)
    if (!matched) {
      throw artifactError('workspace-file/host-not-authorized', 'Execution host is not authorized for this Session')
    }
    return requestedHostId
  }
  const localRoots = scope.roots.filter((root) => root.host.kind === 'local').length
  const execHosts = new Set(scope.roots.flatMap((root) =>
    root.host.kind === 'exec-host' ? [root.host.id] : []))
  if (localRoots > 0 && execHosts.size === 0) return null
  if (localRoots === 0 && execHosts.size === 1) return [...execHosts][0] ?? null
  if (localRoots === 0 && execHosts.size === 0) {
    throw artifactError('workspace-file/host-unavailable', 'Session execution host could not be verified')
  }
  throw artifactError('gateway/bad-request', 'Session has multiple possible file hosts')
}

/**
 * Resolve where a Session's workspace artifacts can be read.
 *
 * A request without sessionId keeps the legacy local route behavior. With a
 * sessionId and the workspaceFiles service, every read uses that service and
 * the Session's authorized scope, so leaving out hostId still selects a remote
 * Session's execution host. A hostId without the service is refused.
 */
async function resolveArtifactAccess(
  ctx: HostContext,
  sessionId: string | null,
  requestedHostId: string | null,
  signal: AbortSignal
): Promise<ArtifactFileAccess> {
  if (sessionId === null) {
    if (requestedHostId !== null) {
      throw artifactError('gateway/bad-request', 'hostId requires sessionId')
    }
    return { kind: 'local' }
  }
  const service = workspaceFilesCapability(ctx)
  if (service === null) {
    if (requestedHostId !== null) {
      throw artifactError('workspace-file/host-unavailable', 'Workspace file service is not available')
    }
    return { kind: 'local' }
  }
  const scope = await service.scopeOf(sessionId, signal)
  if (scope === undefined) {
    throw artifactError('SESSION_QUERY_SESSION_NOT_FOUND', 'Session not found')
  }
  return {
    kind: 'workspace',
    service,
    scope,
    hostId: selectArtifactHostId(scope, requestedHostId)
  }
}

/** Address one workspace resolved path on the selected host. */
function artifactLocation(access: Extract<ArtifactFileAccess, { kind: 'workspace' }>, rawPath: string): WorkspaceLocation {
  return access.hostId === null ? { path: rawPath } : { hostId: access.hostId, path: rawPath }
}

/** Stat one workspace artifact, through workspaceFiles when the Session is scoped. */
async function statArtifactFile(
  ctx: HostContext,
  access: ArtifactFileAccess,
  rawPath: string,
  signal: AbortSignal
): Promise<ArtifactFileStat> {
  if (access.kind === 'workspace') {
    const info = await access.service.stat(access.scope, artifactLocation(access, rawPath), signal)
    return { size: typeof info.bytes === 'number' ? info.bytes : undefined }
  }
  const target = await ctx.fs.resolve(rawPath, { signal })
  const info = await ctx.fs.stat(target, signal)
  if (info === undefined) throw artifactError('workspace-file/not-found', 'Artifact not available')
  if (info.type !== 'file') throw artifactError('workspace-file/not-regular-file', 'Artifact is not a regular file')
  return { size: typeof info.size === 'number' ? info.size : undefined, target }
}

/** Read a complete workspace artifact within the route's byte limit. */
async function readArtifactBytes(
  ctx: HostContext,
  access: ArtifactFileAccess,
  rawPath: string,
  stat: ArtifactFileStat,
  maxBytes: number,
  signal: AbortSignal
): Promise<Uint8Array> {
  if (access.kind === 'workspace') {
    const result = await access.service.readBytes(access.scope, artifactLocation(access, rawPath), {}, signal)
    if (result.data.byteLength > maxBytes) {
      throw artifactError('workspace-file/too-large', 'Artifact exceeds the response limit')
    }
    return result.data
  }
  if (stat.target === undefined) throw artifactError('workspace-file/not-found', 'Artifact not available')
  return ctx.fs.readBytes(stat.target, signal, maxBytes)
}

/** Read a bounded byte window of one workspace artifact. */
async function readArtifactRange(
  ctx: HostContext,
  access: ArtifactFileAccess,
  rawPath: string,
  stat: ArtifactFileStat,
  range: { offset: number, length: number },
  signal: AbortSignal
): Promise<Uint8Array> {
  if (access.kind === 'workspace') {
    const result = await access.service.readBytes(access.scope, artifactLocation(access, rawPath), { range }, signal)
    return result.data
  }
  if (stat.target === undefined) throw artifactError('workspace-file/not-found', 'Artifact not available')
  return ctx.fs.readByteRange(stat.target, range, signal)
}

/**
 * Build one user-provided attachment row with its current size and existence.
 * @param {Record<string, unknown>} ctx - Host context carrying the filesystem.
 * @param {Record<string, unknown>} attachments - attachment service.
 * @param {Record<string, unknown>} artifact - provided entry from the session log fold.
 * @param {AbortSignal} signal - request cancellation.
 * @returns {Promise<Record<string, unknown>>} the row.
 */
async function collectProvidedArtifact(ctx: HostContext, attachments: AttachmentService, artifact: AttachmentRow, signal: AbortSignal) {
  const image = typeof artifact.mediaType === 'string' && artifact.mediaType.startsWith('image/')
  const kind = artifactKind(artifact.name)
  const row = {
    ...artifact,
    mime: image ? artifact.mediaType : kind.mime,
    previewable: image ? true : kind.previewable,
    size: typeof artifact.bytes === 'number' ? artifact.bytes : undefined,
    missing: false
  }
  // The store locates the object; the session log only records the durable
  // reference, so a path that cannot be derived makes the row unavailable.
  let hostPath
  try {
    hostPath = image ? attachments.imageHostPath(artifact) : attachments.fileHostPath(artifact)
  } catch {
    row.missing = true
    return row
  }
  if (typeof hostPath !== 'string') return row
  try {
    const target = await ctx.fs.resolve(hostPath, { signal })
    const info = await ctx.fs.stat(target, signal)
    if (info === undefined || info.type !== 'file') row.missing = true
    else if (typeof info.size === 'number') row.size = info.size
  } catch {
    row.missing = true
  }
  return row
}

/**
 * Fold one Session log into the artifact list this Host can currently serve.
 * @param {Record<string, unknown>} ctx - Host context carrying the filesystem.
 * @param {Record<string, unknown>} snapshot - the Session log snapshot to fold.
 * @param {ArtifactFileAccess} access - local filesystem or the Session's workspaceFiles scope.
 * @param {AbortSignal} signal - request cancellation.
 * @returns {Promise<Array<Record<string, unknown>>>} artifact rows with live file metadata.
 */
async function collectArtifacts(
  ctx: HostContext,
  snapshot: SessionSnapshot,
  access: ArtifactFileAccess,
  signal: AbortSignal
) {
  const attachments = attachmentCapability(ctx)
  const artifacts: Array<ArtifactRow | AttachmentRow> = [
    ...foldArtifacts(snapshot.events, snapshot.session.cwd),
    ...foldUserAttachments(snapshot.events)
  ]
  sortArtifactsNewestFirst(artifacts)
  const rows = []
  for (const artifact of artifacts) {
    signal.throwIfAborted()
    if (isAttachmentRow(artifact)) {
      // A composition without a durable attachment store cannot serve these
      // bytes, so those rows are omitted rather than shown broken.
      if (attachments === null) continue
      rows.push(await collectProvidedArtifact(ctx, attachments, artifact, signal))
      continue
    }
    const kind = artifactKind(artifact.name)
    let size
    let missing = false
    try {
      const info = await statArtifactFile(ctx, access, artifact.path, signal)
      size = info.size
    } catch (error: unknown) {
      const code = errorCode(error)
      if (code === 'workspace-file/not-found'
        || code === 'workspace-file/not-regular-file'
        || code === 'ENOENT') {
        missing = true
      } else {
        throw error
      }
    }
    rows.push({
      ...artifact,
      mime: kind.mime,
      previewable: kind.previewable,
      size,
      missing
    })
  }
  return rows
}

/**
 * `GET /api/session-artifacts.list` — the current Session's artifact entries.
 * @param {Record<string, unknown>} ctx - Host context.
 * @param {Request} request - authenticated request.
 * @returns {Promise<Response>} JSON list or a typed failure.
 */
async function handleList(ctx: HostContext, request: Request) {
  const url = new URL(request.url)
  const sessionId = url.searchParams.get('sessionId')
  if (sessionId === null || sessionId.trim().length === 0) {
    return sendJson(400, { code: 'bad-request', message: 'sessionId is required' })
  }
  const requestedHostId = readRequestedHostId(url)
  if (requestedHostId === null) {
    return sendJson(400, { code: 'bad-request', message: 'hostId must be non-empty and contain no NUL' })
  }
  let origin = null
  try {
    origin = ctx.webServer.getOrigin()
  } catch {
    origin = null
  }
  let artifacts
  let workspaceRoot = null
  let access: ArtifactFileAccess = { kind: 'local' }
  try {
    const snapshot = await ctx.sessionQuery.readSession(sessionId)
    workspaceRoot = snapshot.session.cwd ?? null
    access = await resolveArtifactAccess(ctx, sessionId, requestedHostId.value, request.signal)
    artifacts = await collectArtifacts(ctx, snapshot, access, request.signal)
  } catch (error: unknown) {
    return artifactFailureResponse(request, error, {
      status: 500,
      code: 'list-failed',
      message: 'Session artifacts unavailable',
      expose: true
    })
  }
  const hostId = access.kind === 'workspace' ? access.hostId : null
  return sendJson(200, { sessionId, origin, workspaceRoot, hostId, artifacts })
}

/**
 * `GET|HEAD /api/session-artifacts.raw` — one artifact's bytes.
 * @param {Record<string, unknown>} ctx - Host context.
 * @param {Request} request - authenticated request.
 * @returns {Promise<Response>} the file response or a typed failure.
 */
async function handleRaw(ctx: HostContext, request: Request) {
  const url = new URL(request.url)
  const rawPath = url.searchParams.get('path')
  if (rawPath === null || rawPath.trim().length === 0) {
    return sendJson(400, { code: 'bad-request', message: 'path is required' })
  }
  if (!isArtifactAbsolutePath(rawPath)) {
    return sendJson(400, { code: 'bad-request', message: 'path must be absolute' })
  }
  const requestedSessionId = url.searchParams.get('sessionId')
  const sessionId = typeof requestedSessionId === 'string' && requestedSessionId.trim().length > 0
    ? requestedSessionId
    : null
  const requestedHostId = readRequestedHostId(url)
  if (requestedHostId === null) {
    return sendJson(400, { code: 'bad-request', message: 'hostId must be non-empty and contain no NUL' })
  }
  const disposition = url.searchParams.get('disposition') === 'attachment' ? 'attachment' : 'inline'
  const requestedName = url.searchParams.get('name')
  const name = typeof requestedName === 'string' && requestedName.length > 0
    ? artifactPathBasename(requestedName)
    : artifactPathBasename(rawPath)
  let access
  let info
  try {
    access = await resolveArtifactAccess(ctx, sessionId, requestedHostId.value, request.signal)
    info = await statArtifactFile(ctx, access, rawPath, request.signal)
  } catch (error: unknown) {
    return artifactFailureResponse(request, error, {
      status: 404,
      code: 'not-found',
      message: 'Artifact not available'
    })
  }
  // The URL parameter is a display/download name only. The media type must come
  // from the actual path so a caller cannot turn a text file into executable
  // HTML/SVG by renaming it.
  const kind = artifactKind(artifactPathBasename(rawPath))
  const headers: Record<string, string> = {
    'content-type': kind.mime,
    'content-disposition': contentDisposition(disposition, name),
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
    'content-security-policy': artifactContentSecurityPolicy()
  }
  if (request.method === 'HEAD') {
    if (typeof info.size === 'number') headers['content-length'] = String(info.size)
    return new Response(null, { status: 200, headers })
  }
  let bytes
  try {
    bytes = await readArtifactBytes(ctx, access, rawPath, info, MAX_RAW_BYTES, request.signal)
  } catch (error: unknown) {
    return artifactFailureResponse(request, error, {
      status: 404,
      code: 'not-found',
      message: 'Artifact not available'
    })
  }
  headers['content-length'] = String(bytes.byteLength)
  return new Response(bytes, { status: 200, headers })
}

/**
 * `GET|HEAD /api/session-artifacts.attachment` — one provided attachment's
 * verified bytes.
 *
 * The Session log records the durable reference; the query repeats its fields
 * (never a host path) so the attachment store can verify the object before any
 * byte leaves the Host. Images go through the store's verified image read and
 * report the stored media type; generic files stream through the verified file
 * read, with their type sniffed from the bytes when the name does not say it.
 * @param {Record<string, unknown>} ctx - Host context.
 * @param {Request} request - authenticated request.
 * @returns {Promise<Response>} the file response or a typed failure.
 */
async function handleAttachment(ctx: HostContext, request: Request) {
  const url = new URL(request.url)
  const attachmentId = url.searchParams.get('attachmentId')
  if (attachmentId === null || attachmentId.trim().length === 0) {
    return sendJson(400, { code: 'bad-request', message: 'attachmentId is required' })
  }
  const attachments = attachmentCapability(ctx)
  if (attachments === null) {
    return sendJson(503, { code: 'attachments-unavailable', message: 'Attachments are not available' })
  }
  const disposition = url.searchParams.get('disposition') === 'attachment' ? 'attachment' : 'inline'
  const recordedName = url.searchParams.get('name')
  const mediaType = url.searchParams.get('mediaType')
  const image = mediaType !== null && IMAGE_MEDIA_TYPES.has(mediaType)
  const displayName = typeof recordedName === 'string' && recordedName.length > 0
    ? artifactPathBasename(recordedName)
    : image ? 'image' : 'attachment'
  let bytes
  let mime
  if (image) {
    const recordedBytes = queryInteger(url, 'bytes', 1)
    const width = queryInteger(url, 'width', 1)
    const height = queryInteger(url, 'height', 1)
    if (recordedBytes === null || width === null || height === null) {
      return sendJson(400, { code: 'bad-request', message: 'Image attachment metadata is required' })
    }
    let stored
    try {
      stored = await attachments.readImage({
        attachmentId,
        mediaType,
        bytes: recordedBytes,
        width,
        height,
        ...(typeof recordedName === 'string' && recordedName.length > 0 ? { name: recordedName } : {})
      }, request.signal)
    } catch (error: unknown) {
      return attachmentFailure(request, error)
    }
    bytes = stored.data
    mime = stored.ref.mediaType
  } else {
    const recordedBytes = queryInteger(url, 'bytes', 0)
    if (recordedBytes === null) {
      return sendJson(400, { code: 'bad-request', message: 'Attachment size is required' })
    }
    try {
      bytes = await readAttachmentFile(attachments, {
        attachmentId,
        name: displayName,
        bytes: recordedBytes
      }, request.signal)
    } catch (error: unknown) {
      if (request.signal.aborted) return sendJson(499, { code: 'aborted', message: 'request aborted' })
      const code = errorCode(error)
      if (code === 'FS_TOO_LARGE') {
        return sendJson(413, {
          code: 'too-large',
          message: `Attachment exceeds ${MAX_RAW_BYTES} bytes`
        })
      }
      return attachmentFailure(request, error)
    }
    mime = sniffMediaType(bytes) ?? artifactKind(displayName).mime
  }
  const headers: Record<string, string> = {
    'content-type': mime,
    'content-disposition': contentDisposition(disposition, displayName),
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
    'content-security-policy': artifactContentSecurityPolicy()
  }
  headers['content-length'] = String(bytes.byteLength)
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers })
  return new Response(bytes, { status: 200, headers })
}

/**
 * `GET /api/session-artifacts.preview` — one bounded hover-preview descriptor.
 * @param {Record<string, unknown>} ctx - Host context.
 * @param {Request} request - authenticated request.
 * @returns {Promise<Response>} JSON descriptor or a typed failure.
 */
async function handlePreview(ctx: HostContext, request: Request) {
  const url = new URL(request.url)
  const rawPath = url.searchParams.get('path')
  if (rawPath === null || rawPath.trim().length === 0) {
    return sendJson(400, { code: 'bad-request', message: 'path is required' })
  }
  if (!isArtifactAbsolutePath(rawPath)) {
    return sendJson(400, { code: 'bad-request', message: 'path must be absolute' })
  }
  const requestedSessionId = url.searchParams.get('sessionId')
  const sessionId = typeof requestedSessionId === 'string' && requestedSessionId.trim().length > 0
    ? requestedSessionId
    : null
  const requestedHostId = readRequestedHostId(url)
  if (requestedHostId === null) {
    return sendJson(400, { code: 'bad-request', message: 'hostId must be non-empty and contain no NUL' })
  }
  const requestedName = url.searchParams.get('name')
  const name = typeof requestedName === 'string' && requestedName.length > 0
    ? artifactPathBasename(requestedName)
    : artifactPathBasename(rawPath)
  let access
  let info
  try {
    access = await resolveArtifactAccess(ctx, sessionId, requestedHostId.value, request.signal)
    info = await statArtifactFile(ctx, access, rawPath, request.signal)
  } catch (error: unknown) {
    return artifactFailureResponse(request, error, {
      status: 404,
      code: 'not-found',
      message: 'Artifact not available'
    })
  }
  const actualName = artifactPathBasename(rawPath)
  const kind = artifactKind(actualName)
  const previewKind = previewKindOf(actualName)
  const descriptor = {
    path: rawPath,
    name,
    mime: kind.mime,
    size: typeof info.size === 'number' ? info.size : null,
    previewable: kind.previewable,
    kind: previewKind
  }
  if (previewKind !== 'text') return sendJson(200, descriptor)
  let bytes
  try {
    bytes = await readArtifactRange(
      ctx,
      access,
      rawPath,
      info,
      { offset: 0, length: PREVIEW_TEXT_BYTES },
      request.signal
    )
  } catch (error: unknown) {
    return artifactFailureResponse(request, error, {
      status: 500,
      code: 'preview-failed',
      message: 'Preview unavailable',
      expose: true
    })
  }
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
  if (text.includes('\u0000')) return sendJson(200, { ...descriptor, kind: 'binary' })
  return sendJson(200, {
    ...descriptor,
    text,
    truncated: typeof info.size === 'number' && info.size > bytes.byteLength
  })
}

/**
 * Register the feature's routes inside Connection's authentication and trust fence.
 * @param {Record<string, unknown>} ctx - Host context.
 * @returns {void}
 */
export function installSessionArtifacts(ctx: HostContext) {
  ctx.effect(() => ctx.connection.fetch.register({
    path: LIST_ROUTE,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: (request: Request) => handleList(ctx, request)
  }), `power-suite: session-artifacts GET ${LIST_ROUTE}`)
  ctx.effect(() => ctx.connection.fetch.register({
    path: RAW_ROUTE,
    methods: ['GET', 'HEAD'],
    requestBody: 'buffered',
    fetch: (request: Request) => handleRaw(ctx, request)
  }), `power-suite: session-artifacts GET ${RAW_ROUTE}`)
  ctx.effect(() => ctx.connection.fetch.register({
    path: ATTACHMENT_ROUTE,
    methods: ['GET', 'HEAD'],
    requestBody: 'buffered',
    fetch: (request: Request) => handleAttachment(ctx, request)
  }), `power-suite: session-artifacts GET ${ATTACHMENT_ROUTE}`)
  ctx.effect(() => ctx.connection.fetch.register({
    path: PREVIEW_ROUTE,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: (request: Request) => handlePreview(ctx, request)
  }), `power-suite: session-artifacts GET ${PREVIEW_ROUTE}`)
}
