/**
 * Copy dictionaries for the Session panel's pending-input activity.
 *
 * @module
 */

/** Locale namespace of the pending-input activity. */
export const PENDING_NS = 'powerSuitePendingInput'

/** English copy for the pending-input section. */
export const PENDING_EN: Record<string, string> = {
  'pending.section': 'Pending input',
  'pending.question': 'Waiting for your answer',
  'pending.planReview': 'Plan waiting for your review',
  'pending.approval': 'Approval requested: {tool}',
  'pending.other': 'Waiting for your input'
}

/** Chinese copy for the pending-input section. */
export const PENDING_ZH: Record<string, string> = {
  'pending.section': '待你处理',
  'pending.question': '等待你的回答',
  'pending.planReview': '计划等待你审阅',
  'pending.approval': '请求批准：{tool}',
  'pending.other': '等待你的输入'
}
