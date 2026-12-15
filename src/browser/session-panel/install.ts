/**
 * Session panel wiring for the pending-input activity.
 *
 * The panel service and the status table are optional Client services: outside
 * a Web composition that includes them this installer does nothing, and the
 * rest of power-suite keeps working. The activity is reported once per Session
 * observed by a mounted panel, and its snapshot follows
 * `uiSession.sessionStatus`.
 *
 * @module
 */

import { PENDING_EN, PENDING_NS, PENDING_ZH } from './copy.ts'
import {
  pendingActivityItems,
  type PendingActivityItem,
  type PendingActivityTranslate
} from './pending.ts'

/** One observable Session status table (`uiSession.sessionStatus`). */
export interface PendingStatusSource {
  getSnapshot(): ReadonlyMap<string, unknown>
  subscribe(listener: () => void): () => void
}

/** The `sessionPanelActivities` service slice this installer reads. */
export interface PendingActivitiesService {
  register(activity: {
    readonly id: string
    readonly order?: number
    readonly title: () => string
    readonly observe: (sessionId: string) => {
      getSnapshot(): readonly PendingActivityItem[]
      subscribe(listener: () => void): () => void
    }
  }): () => void
}

/** Locale service slice the installer reads. */
export interface PendingLocaleService {
  bind(namespace: string): PendingActivityTranslate
  register(namespace: string, dictionaries: { en: Record<string, string>, zh: Record<string, string> }): () => void
  subscribe(listener: () => void): () => void
  getSnapshot(): unknown
  resolveText?(text: unknown): string
}

/** Client root context slice the pending-input installer reads. */
export interface PendingInputContext {
  effect(setup: () => (() => void) | void, label?: string): void
  inject(names: string | readonly string[], callback: (scope: unknown) => void): unknown
  locale: PendingLocaleService
}

/** The injection scope Cordis hands the dynamic-injection callback. */
interface PendingInjectionScope {
  get(service: string): unknown
  effect(setup: () => (() => void) | void, label?: string): void
}

/** Stable ids and order of the pending-input section. */
const ACTIVITY_ID = 'power-suite.pending-input'
/** After change requests (100) and before subagents (200): a user-facing wait leads. */
const ACTIVITY_ORDER = 150

/**
 * Observe one Session's pending request as one attention activity item.
 * @param statuses - live Session status table.
 * @param sessionId - Session the panel observes.
 * @param t - locale seat bound to this feature.
 * @param locale - locale service used to re-render on a language switch.
 * @returns the activity's snapshot.
 */
function observePending(
  statuses: PendingStatusSource,
  sessionId: string,
  t: PendingActivityTranslate,
  locale: PendingLocaleService
): { getSnapshot(): readonly PendingActivityItem[], subscribe(listener: () => void): () => void } {
  let cachedStatuses: ReadonlyMap<string, unknown> | undefined
  let cachedLocale: unknown
  let cached: readonly PendingActivityItem[] = []
  const resolveText = typeof locale.resolveText === 'function'
    ? (value: unknown): string | undefined => {
      try {
        return locale.resolveText?.(value)
      } catch {
        return undefined
      }
    }
    : undefined
  const getSnapshot = (): readonly PendingActivityItem[] => {
    const nextStatuses = statuses.getSnapshot()
    const nextLocale = locale.getSnapshot()
    if (nextStatuses !== cachedStatuses || nextLocale !== cachedLocale) {
      cachedStatuses = nextStatuses
      cachedLocale = nextLocale
      cached = pendingActivityItems(nextStatuses, sessionId, t, resolveText)
    }
    return cached
  }
  const subscribe = (listener: () => void): (() => void) => {
    const offStatus = statuses.subscribe(listener)
    const offLocale = locale.subscribe(listener)
    return () => {
      offStatus()
      offLocale()
    }
  }
  return { getSnapshot, subscribe }
}

/**
 * Register the pending-input activity when the Session panel service exists.
 * @param ctx - client root context.
 */
export function installPendingActivity(ctx: PendingInputContext): void {
  ctx.effect(() => ctx.locale.register(PENDING_NS, { en: PENDING_EN, zh: PENDING_ZH }), 'power-suite: pending-input dictionaries')
  const t = ctx.locale.bind(PENDING_NS)
  try {
    ctx.inject(['sessionPanelActivities', 'uiSession', 'uiSession.sessionStatus'], (scope) => {
      const injection = scope as PendingInjectionScope | undefined
      if (injection === undefined || typeof injection.get !== 'function' || typeof injection.effect !== 'function') return
      const activities = injection.get('sessionPanelActivities') as PendingActivitiesService | undefined
      const uiSession = injection.get('uiSession') as { sessionStatus?: PendingStatusSource } | undefined
      const statuses = uiSession?.sessionStatus
      if (activities === undefined || typeof activities.register !== 'function' || statuses === undefined) return
      const dispose = activities.register({
        id: ACTIVITY_ID,
        order: ACTIVITY_ORDER,
        title: () => t('pending.section'),
        observe: (sessionId) => observePending(statuses, String(sessionId), t, ctx.locale)
      })
      injection.effect(() => dispose, 'power-suite: pending-input activity')
    })
  } catch {
    // A host without dynamic injection keeps the rest of the plugin working.
  }
}
