/**
 * Unit tests for the Session panel's pending-interaction activity item.
 *
 * The item is a pure projection of `uiSession.sessionStatus`: attention while
 * the Session waits for a question, a plan review, or an approval, and nothing
 * once the request is answered.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { pendingActivityItems } from '../src/browser/session-panel/pending.ts'

/** Translate seat that keeps the key and its parameters visible in assertions. */
function t(key, params) {
  return params === undefined ? key : `${key}(${Object.values(params).join(',')})`
}

/** One Session status table with one pending interaction. */
function statusesFor(pending) {
  return new Map([['session-1', { running: false, pendingInteraction: pending }]])
}

test('no pending interaction yields no item', () => {
  assert.deepEqual(pendingActivityItems(new Map(), 'session-1', t), [])
  assert.deepEqual(pendingActivityItems(new Map([['session-1', { running: true }]]), 'session-1', t), [])
  assert.deepEqual(pendingActivityItems(undefined, 'session-1', t), [])
})

test('a question is one attention item carrying its question text as the detail', () => {
  const items = pendingActivityItems(statusesFor({
    kind: 'question', key: 'question-1', sessionId: 'session-1',
    questions: [{ question: 'Which color?' }, { question: 'How many?' }]
  }), 'session-1', t)
  assert.equal(items.length, 1)
  assert.deepEqual(items[0], {
    id: 'pending:question-1',
    status: 'attention',
    text: 'pending.question',
    details: { description: ['Which color?', 'How many?'] }
  })
})

test('a plan review uses its own copy and keeps the review question in the detail', () => {
  const [item] = pendingActivityItems(statusesFor({
    kind: 'plan-review', key: 'plan-1', sessionId: 'session-1',
    questions: [{ question: 'Approve this plan?' }]
  }), 'session-1', t)
  assert.equal(item.text, 'pending.planReview')
  assert.deepEqual(item.details, { description: ['Approve this plan?'] })
})

test('an approval names the tool and keeps the reason in the detail', () => {
  const [item] = pendingActivityItems(statusesFor({
    kind: 'approval', key: 'approval-1', sessionId: 'session-1',
    toolName: 'Bash', reason: 'Run the test suite'
  }), 'session-1', t)
  assert.equal(item.text, 'pending.approval(Bash)')
  assert.deepEqual(item.details, { description: ['Run the test suite'] })
})

test('a localized approval reason wins over the raw reason', () => {
  const [item] = pendingActivityItems(statusesFor({
    kind: 'approval', key: 'approval-2', sessionId: 'session-1',
    toolName: 'Bash', reason: 'Run the test suite', displayReason: { en: 'Run the test suite', zh: '运行测试' }
  }), 'session-1', t, (value) => (value && typeof value === 'object' ? value.zh : undefined))
  assert.deepEqual(item.details, { description: ['运行测试'] })
})

test('an unrecognized pending kind still reports attention without claiming a domain', () => {
  const [item] = pendingActivityItems(statusesFor({
    kind: 'connector', key: 'connector-1', sessionId: 'session-1'
  }), 'session-1', t)
  assert.equal(item.text, 'pending.other')
  assert.equal(item.id, 'pending:connector-1')
  assert.equal(item.details, undefined)
})

test('a reopened read-only question or plan-review card is not reported as waiting', () => {
  for (const kind of ['question', 'plan-review']) {
    const items = pendingActivityItems(statusesFor({
      kind, key: `${kind}-review`, sessionId: 'session-1',
      questions: [{ question: 'Already answered?' }],
      review: [{ id: 'q1', question: 'Already answered?', selected: ['Yes'], custom: '' }]
    }), 'session-1', t)
    assert.deepEqual(items, [], `${kind} review is not a live request`)
  }
})

test('a pending interaction without a key still yields a stable kind-based item', () => {
  const [item] = pendingActivityItems(statusesFor({
    kind: 'question', sessionId: 'session-1', questions: [{ question: 'Proceed?' }]
  }), 'session-1', t)
  assert.equal(item.id, 'pending:question')
})
