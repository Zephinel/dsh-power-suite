/**
 * Unit tests for the Session panel Artifacts row's Session scoping.
 *
 * The right Sidebar's `openTab('files')` acts on the on-screen Session, so a
 * Session panel of another Session (a subagent side chat, for example) must
 * not show the row.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { artifactsRowIsForSidebar } from '../src/browser/artifacts/row-scope.ts'

test('the row shows only for the Session the right Sidebar is mounted for', () => {
  assert.equal(artifactsRowIsForSidebar('session-a', 'session-a'), true)
  assert.equal(artifactsRowIsForSidebar('session-a', 'session-b'), false)
  assert.equal(artifactsRowIsForSidebar('session-a', null), false)
})

test('a host without a mounted snapshot keeps the row', () => {
  assert.equal(artifactsRowIsForSidebar('session-a', undefined), true)
})

test('a missing Session id never shows the row', () => {
  assert.equal(artifactsRowIsForSidebar(undefined, 'session-a'), false)
  assert.equal(artifactsRowIsForSidebar('', 'session-a'), false)
})
