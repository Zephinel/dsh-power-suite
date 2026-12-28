/**
 * Host half of the suite's `session-activity` feature: one Session projection
 * state that folds last-activity time from the committed event log.
 *
 * The old ledger listened to `session/event`, stored a Host JSON document and
 * served it through a route. This projection has the same authority — the
 * Session's committed events — as a derived State Map state: the projection
 * registry keeps it current for every Session and its client view travels in
 * the Session summary. No separate durable document, seed, route or poll.
 *
 * The state is the max `event.time` over explicit activity-bearing event
 * types, from the Session's creation time (`header.createdAt`) up. Unknown
 * future event types are ignored (an event may under-report, never fabricate
 * recency). A fork ignores the inherited event prefix (`event.seq <
 * inheritedEventCount`) and starts from its own creation time, matching DSH's
 * other projections' fork convention. A change of the fold semantics bumps
 * `stateVersion`, which invalidates only cached checkpoint rows and re-folds
 * from the log.
 *
 * @module
 */

import { z } from 'zod'
import type { HostContext } from '../../host/context.ts'
import { SESSION_ACTIVITY_PROJECTION_KEY } from '../../shared/protocol.ts'
import { harnessHome } from '../read-acks/host.ts'
import { createSessionPinStore } from '../session-pins/store.ts'

/** Projection key: the client reads it from each Session summary's view values. */
export const SESSION_ACTIVITY_KEY = SESSION_ACTIVITY_PROJECTION_KEY

/** Persisted-form version; bump when the state or transition shape changes. */
export const SESSION_ACTIVITY_STATE_VERSION = 1

/** Largest accepted epoch-millisecond time. */
const MAX_ACTIVITY_TIME = Number.MAX_SAFE_INTEGER

/** The state schema validates persisted rows before they seed a fold. */
export const sessionActivityStateSchema = z.object({
  lastActivityAt: z.number().nonnegative().max(MAX_ACTIVITY_TIME),
  inheritedEventCount: z.number().int().nonnegative().max(MAX_ACTIVITY_TIME)
}).strict()

/** Client view schema: the numeric last-activity time only. */
export const sessionActivityViewSchema = z.number().nonnegative().max(MAX_ACTIVITY_TIME)

/** One Session's last-activity state. */
export interface SessionActivityState {
  /** Max activity-bearing event time, or the Session creation time. */
  readonly lastActivityAt: number
  /** Events below this seq are inherited from a fork source and ignored. */
  readonly inheritedEventCount: number
}

/** Header fields the init reads. */
interface SessionHeaderLike {
  readonly createdAt?: unknown
}

/** Event fields the fold reads. */
interface SessionEventLike {
  readonly type?: unknown
  readonly time?: unknown
  readonly seq?: unknown
}

/** Synthetic seed/maintenance event types that must never count as activity. */
const SEED_EVENT_PATTERN = /(?:^|[/-])seed$/i

/**
 * Known metadata/automation `SessionEventMap` types that must NOT advance
 * activity: request bookkeeping, title/title-request metadata, seed closers,
 * and an automation delivery acknowledgement. They can be written long after
 * the last real work and would otherwise resurrect an already-read dot.
 */
export const NON_ACTIVITY_EVENT_TYPES = new Set([
  'request/header',
  'request/context',
  'session/title',
  'session/title-llm-request',
  'session/end-seed',
  'session-log-deepseek/delivery-accepted',
  'web/deepseek-search-llm-request'
])

/**
 * Explicit allowlist of known activity-bearing DSH `SessionEventMap` types
 * (core + installed plugin augmentations): turns/steps/messages/tools/jobs,
 * command and compaction runs, subagent state, goal/todo changes, approval and
 * mode/user-selection actions, workspace/deliverable/schedule changes, team
 * traffic, feedback/image operations and retry/workflow progress. Unknown
 * future or plugin event types are ignored (a missing event only under-reports,
 * never fabricates recency), as are the metadata types above.
 */
export const ACTIVITY_EVENT_TYPES = new Set([
  'turn/start', 'turn/end', 'step/start', 'step/end',
  'user/message', 'developer/message', 'system/message', 'assistant/message', 'assistant/attempt',
  'tool/call', 'tool/result', 'tool/ptc-dispatch', 'tool/ptc-dispatch-start',
  'job/registered', 'job/settled',
  'command/run', 'command/done',
  'compaction/start', 'compaction/end', 'compaction/prune', 'compaction/summary',
  'subagent/catalog', 'subagent/descriptor', 'subagent/model-selection-policy',
  'goal/change', 'todo/write',
  'approval/asked', 'approval/decided', 'approval/policy',
  'agent-preset/selected', 'plan/mode', 'sandbox/mode', 'model/selection', 'permission/preset',
  'working-directory/change', 'workspace/changes', 'environment/change', 'deliverables/presented', 'schedule/change',
  'team/member', 'team/message/queued', 'team/message/delivered', 'team/task',
  'image/offload', 'feedback/message-put', 'feedback/message-delete', 'feedback/record',
  'agent/inbox/spliced', 'llm/retry', 'llm/retry-started',
  'tool-workflow/agent-start', 'tool-workflow/agent-end', 'tool-workflow/run-start', 'tool-workflow/run-end',
  // Known hook events; no emitter in this install yet, kept for forward
  // compatibility so a future hook plugin's real activity is not under-counted.
  'hook/invoked', 'hook/result'
])

/**
 * Whether a committed event type is a synthetic seed/maintenance boundary.
 * @param type - event type.
 * @returns whether it must be ignored.
 */
export function isSyntheticSeedEvent(type: unknown): boolean {
  return typeof type === 'string' && SEED_EVENT_PATTERN.test(type)
}

/**
 * Whether one committed event type is activity-bearing under the explicit
 * allowlist above.
 * @param type - event type.
 * @returns whether it advances the activity state.
 */
export function isActivityBearingEvent(type: unknown): boolean {
  return typeof type === 'string' && ACTIVITY_EVENT_TYPES.has(type) && !NON_ACTIVITY_EVENT_TYPES.has(type)
}

/**
 * Whether one value is an accepted activity time (positive finite epoch ms).
 * @param value - candidate time.
 * @returns whether it may advance the state.
 */
export function isActivityTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

/**
 * Session projection definition for last-activity time.
 *
 * `init` stores the fork-inherited prefix length so `apply` can ignore those
 * events without access to the data's inherited count. The view is the plain
 * numeric time; the Session summary carries it to every client list.
 */
export const sessionActivityProjection = {
  key: SESSION_ACTIVITY_KEY,
  stateVersion: SESSION_ACTIVITY_STATE_VERSION,
  stateSchema: sessionActivityStateSchema,
  init: (header: SessionHeaderLike, inheritedEventCount: number): SessionActivityState => ({
    lastActivityAt: typeof header.createdAt === 'number'
      && Number.isInteger(header.createdAt)
      && header.createdAt > 0
      && header.createdAt <= MAX_ACTIVITY_TIME
      ? header.createdAt
      : 0,
    inheritedEventCount: typeof inheritedEventCount === 'number' && Number.isInteger(inheritedEventCount) && inheritedEventCount >= 0
      ? inheritedEventCount
      : 0
  }),
  apply: (state: SessionActivityState, event: SessionEventLike): SessionActivityState => {
    const seq = typeof event.seq === 'number' ? event.seq : 0
    if (seq < state.inheritedEventCount) return state
    if (isSyntheticSeedEvent(event.type) || !isActivityBearingEvent(event.type)) return state
    if (!isActivityTime(event.time) || event.time <= state.lastActivityAt) return state
    return { lastActivityAt: event.time, inheritedEventCount: state.inheritedEventCount }
  },
  wire: {
    viewSchema: sessionActivityViewSchema,
    view: (state: SessionActivityState): number => state.lastActivityAt
  }
}

/** Backfill only Sessions whose last prompt/creation is this recent (max retention). */
export const ACTIVITY_BACKFILL_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

/** Projection-cache surface the backfill needs. */
interface ActivityProjectionCache {
  checkpointRowsForHeader(header: unknown): Record<string, { readonly val?: unknown, readonly ver?: unknown } | undefined> | undefined
  write(session: unknown): Promise<void>
}

/** Data view returned by a read-mode `ctx.sessionData.open`. */
interface ReadonlyActivityData {
  readonly header: unknown
  readonly inheritedEventCount: number
  getStates(): unknown
}

/** `ctx.sessionData` slice the backfill reads. */
interface ActivitySessionDataService {
  open(id: string, options: { readonly mode: 'read' }): Promise<ReadonlyActivityData>
}

/** One `sessionQuery.listSessions()` record the backfill reads. */
interface ActivitySessionRecord {
  readonly header?: unknown
  readonly live?: unknown
  readonly persisted?: unknown
}

/**
 * Write the one-time projection-cache row for Sessions stored before this
 * projection existed. DSH's cold Session list serves summary views from cached
 * rows only; a key never checkpointed has no row, so those Sessions would fall
 * back to the prompt-time summary until opened. For each cold Session missing
 * the key (within the retention horizon) this folds the state from its log
 * through `ctx.sessionData`, writes the cache record via the projection cache,
 * and lets the next Session-list read carry the projection value.
 *
 * This is a background, fail-soft startup pass: per-Session errors are
 * swallowed and the rest continue. It is process-local and idempotent because
 * a Session that already has the row is skipped.
 * @param ctx - Host context.
 * @param now - clock for the recency filter (tests).
 * @param pinnedOverride - pinned Session ids (tests); read from the Host pin document otherwise.
 * @param isCancelled - stop when the owning plugin fiber is disposed (install passes its flag).
 * @returns how many cache records were written.
 */
export async function backfillActivityProjection(
  ctx: HostContext,
  now = Date.now(),
  pinnedOverride?: ReadonlySet<string>,
  isCancelled?: () => boolean
): Promise<number> {
  if (typeof ctx.get !== 'function' || ctx.sessionQuery === undefined || typeof ctx.sessionQuery.listSessions !== 'function') return 0
  const cache = ctx.get('sessionProjectionCache') as ActivityProjectionCache | undefined
  const dataService = ctx.get('sessionData') as ActivitySessionDataService | undefined
  if (cache === undefined || typeof cache.checkpointRowsForHeader !== 'function' || typeof cache.write !== 'function') return 0
  if (dataService === undefined || typeof dataService.open !== 'function') return 0
  let pinnedIds = pinnedOverride
  if (pinnedIds === undefined) {
    try {
      const pinned = await createSessionPinStore(harnessHome()).get()
      pinnedIds = new Set(Array.isArray(pinned.pinned) ? pinned.pinned : [])
    } catch {
      pinnedIds = new Set()
    }
  }
  let records: unknown
  try {
    records = await ctx.sessionQuery.listSessions()
  } catch {
    return 0
  }
  if (!Array.isArray(records)) return 0
  const liveStore = ctx.get('sessions') as { get?(id: string): unknown } | undefined
  let written = 0
  for (const raw of records as readonly ActivitySessionRecord[]) {
    if (isCancelled?.() === true) break
    if (raw === null || typeof raw !== 'object' || raw.header === null || typeof raw.header !== 'object') continue
    const header = raw.header as { id?: unknown; createdAt?: unknown } & Record<string, unknown>
    const id = typeof header.id === 'string' ? header.id : ''
    if (id.length === 0 || raw.live === true || raw.persisted === false) continue
    let rows: Record<string, { readonly val?: unknown, readonly ver?: unknown } | undefined> | undefined
    try {
      rows = cache.checkpointRowsForHeader(header)
    } catch {
      rows = undefined
    }
    const existingRow = rows !== null && rows !== undefined ? rows[SESSION_ACTIVITY_KEY] : undefined
    if (existingRow !== undefined && existingRow.ver === SESSION_ACTIVITY_STATE_VERSION) continue
    const summary = rows?.sessionListMetadata?.val
    const lastPromptAt = summary !== null && typeof summary === 'object'
      && typeof (summary as Record<string, unknown>).lastPromptAt === 'number'
      ? (summary as Record<string, unknown>).lastPromptAt as number
      : 0
    const createdAt = typeof header.createdAt === 'number' && Number.isFinite(header.createdAt) ? header.createdAt : 0
    const updatedAt = Math.max(createdAt, lastPromptAt)
    if (!pinnedIds.has(id) && updatedAt > 0 && now - updatedAt > ACTIVITY_BACKFILL_MAX_AGE_MS) continue
    // Another code path may have made the Session live while this pass ran.
    if (typeof liveStore?.get === 'function' && liveStore.get(id) !== undefined) continue
    try {
      const data = await dataService.open(id, { mode: 'read' })
      if (isCancelled?.() === true) break
      if (typeof liveStore?.get === 'function' && liveStore.get(id) !== undefined) continue
      // The cache's write only reads readonlyView().getStates(); a read data
      // view answers that for this one-shot checkpoint, without entering the
      // Session or emitting session/created.
      const checkpointSubject = {
        id,
        header: data.header,
        inheritedEventCount: data.inheritedEventCount,
        readonlyView: () => data
      }
      await cache.write(checkpointSubject)
      written += 1
    } catch {
      // A corrupt/unavailable Session must not stop the remaining backfill.
    }
    if (written > 0 && written % 8 === 0) await new Promise(resolve => setTimeout(resolve, 0))
  }
  return written
}

/** The projection service slice the installer calls. */
export interface SessionProjectionsService {
  register(definition: unknown): unknown
}

/**
 * Register the activity projection. The registration belongs to this plugin's
 * fiber; releasing the plugin releases the key from the live drives.
 * @param ctx - Host context.
 * @returns when the projection registration has settled.
 */
export async function installSessionActivity(ctx: HostContext): Promise<void> {
  const projections = ctx.sessionProjections as SessionProjectionsService | undefined
  if (projections === undefined || typeof projections.register !== 'function') return
  try {
    await projections.register(sessionActivityProjection)
  } catch (error) {
    // Registration is one feature; a rejected unit must not sink the other
    // Host routes installed by apply().
    const logger = (ctx as { logger?: { warn?: (message: string) => void } }).logger
    logger?.warn?.(`power-suite: session activity projection registration failed: ${error instanceof Error ? error.message : String(error)}`)
    return
  }
  // The backfill runs after activation without blocking it, but stays bound to
  // this plugin fiber: disposal flips the flag and the pass leaves at its next
  // checkpoint.
  let disposed = false
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => { disposed = true }, 'power-suite: session-activity backfill')
  }
  // Cold Session-list rows read summary values from cached checkpoint rows only,
  // so fill the missing rows in the background (never block plugin activation).
  void backfillActivityProjection(ctx, Date.now(), undefined, () => disposed).catch(() => undefined)
}
