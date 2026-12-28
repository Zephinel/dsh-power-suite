/**
 * Pure settings-payload model for the browser half.
 *
 * The Host owns the durable settings document; the browser only keeps the
 * fields this build understands and merges them over the shared defaults.
 *
 * @module
 */
import {
  ACTIVE_PROJECT_DAYS,
  ACTIVE_PROJECT_FIELD,
  DEFAULT_SETTINGS,
  PROMPT_HISTORY_MODIFIERS,
  PROMPT_HISTORY_MODIFIER_FIELD,
  RECENT_SESSION_FIELD,
  RECENT_SESSION_MINUTES,
  type PromptHistoryModifier,
  type Settings
} from '../../shared/protocol.ts'

/**
 * Keep only settings fields this build understands.
 * @param raw - decoded settings object.
 * @returns recognized fields.
 */
export function knownSettings(raw: unknown): Partial<Settings> {
  const settings: Partial<Settings> = {}
  if (raw === null || typeof raw !== 'object') return settings
  const value = raw as Record<string, unknown>
  if ((PROMPT_HISTORY_MODIFIERS as readonly unknown[]).includes(value[PROMPT_HISTORY_MODIFIER_FIELD])) {
    settings[PROMPT_HISTORY_MODIFIER_FIELD] = value[PROMPT_HISTORY_MODIFIER_FIELD] as Settings['promptHistoryModifier']
  }
  if ((RECENT_SESSION_MINUTES as readonly unknown[]).includes(value[RECENT_SESSION_FIELD])) {
    settings[RECENT_SESSION_FIELD] = value[RECENT_SESSION_FIELD] as number
  }
  if ((ACTIVE_PROJECT_DAYS as readonly unknown[]).includes(value[ACTIVE_PROJECT_FIELD])) {
    settings[ACTIVE_PROJECT_FIELD] = value[ACTIVE_PROJECT_FIELD] as number
  }
  return settings
}

/**
 * Merge one Host settings payload over the shared defaults.
 * @param payload - decoded response body (`{ settings }`).
 * @returns the merged settings.
 */
export function mergeSettingsPayload(payload: unknown): Settings {
  const raw = payload !== null && typeof payload === 'object'
    ? (payload as Record<string, unknown>).settings
    : undefined
  return { ...DEFAULT_SETTINGS, ...knownSettings(raw) }
}

/**
 * Modifier choices that make sense on one platform.
 *
 * On Apple platforms Control is a distinct key from Command, so the explicit
 * Control option is shown. On other platforms the primary option already is
 * Ctrl, so a second Ctrl option is omitted.
 * @param apple - whether the browser runs on an Apple platform.
 * @returns the visible modifier modes in display order.
 */
export function visibleHistoryModifiers(apple: boolean): readonly PromptHistoryModifier[] {
  return apple ? PROMPT_HISTORY_MODIFIERS : PROMPT_HISTORY_MODIFIERS.filter((mode) => mode !== 'ctrl')
}

/**
 * The visible radio that represents a stored modifier on one platform.
 * @param current - stored modifier mode.
 * @param apple - whether the browser runs on an Apple platform.
 * @returns the mode whose radio should appear selected.
 */
export function selectedHistoryModifier(current: PromptHistoryModifier, apple: boolean): PromptHistoryModifier {
  return !apple && current === 'ctrl' ? 'primary' : current
}
