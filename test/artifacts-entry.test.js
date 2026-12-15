/**
 * Unit tests for the one-shot Artifacts view request used by the Session
 * panel's Environment row.
 *
 * The Files-header action owns the view state, so another surface can only ask
 * it to open. This store carries that request per Session until the action
 * mounted for that Session consumes it.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  requestArtifactsView,
  subscribeArtifactsViewRequests,
  takeArtifactsViewRequest
} from '../src/browser/artifacts/view-request.ts'

test('a request is consumed once for its own Session', () => {
  requestArtifactsView('session-a')
  assert.equal(takeArtifactsViewRequest('session-a'), true, 'the requesting Session consumes it')
  assert.equal(takeArtifactsViewRequest('session-a'), false, 'a second consumer finds nothing')
})

test('requests are independent per Session', () => {
  requestArtifactsView('session-a')
  requestArtifactsView('session-b')
  assert.equal(takeArtifactsViewRequest('session-b'), true)
  assert.equal(takeArtifactsViewRequest('session-a'), true)
})

test('an empty Session id never queues a request', () => {
  requestArtifactsView('')
  assert.equal(takeArtifactsViewRequest(''), false)
})

test('a request whose Files tab never mounts expires instead of lingering', () => {
  const realNow = Date.now
  let now = realNow()
  Date.now = () => now
  try {
    requestArtifactsView('session-stale')
    now += 5_001
    assert.equal(takeArtifactsViewRequest('session-stale'), false)
  } finally {
    Date.now = realNow
  }
})

test('subscribers hear every request until they unsubscribe', () => {
  let heard = 0
  const stop = subscribeArtifactsViewRequests(() => { heard += 1 })
  requestArtifactsView('session-a')
  requestArtifactsView('session-b')
  assert.equal(heard, 2)
  stop()
  requestArtifactsView('session-c')
  assert.equal(heard, 2, 'the unsubscribed listener stays silent')
  takeArtifactsViewRequest('session-a')
  takeArtifactsViewRequest('session-b')
  takeArtifactsViewRequest('session-c')
})
