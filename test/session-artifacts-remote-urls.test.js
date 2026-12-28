/**
 * Browser-side scope contracts for remote Session artifacts.
 *
 * Raw URLs carry the authorizing sessionId and execution hostId; the native
 * file address carries the host query DSH's file resource parser expects; and
 * Quick Look's descriptor cache does not collapse equal paths on different
 * Sessions or hosts.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { artifactFileAddress, rawUrl } from '../src/browser/artifacts/urls.ts'
import { quickLookCacheKey } from '../src/browser/hover-quick-look/model.ts'

const artifact = {
  path: '/remote/out.txt',
  name: 'out.txt',
  attachmentId: '',
  provided: false,
  presented: true
}

test('a raw artifact URL carries the authorizing Session and execution host', () => {
  const previous = globalThis.document
  globalThis.document = { baseURI: 'https://gui.example/' }
  try {
    const url = new URL(rawUrl(artifact, 'inline', 'https://lan.example', {
      sessionId: 'session-1',
      hostId: 'host-1'
    }))
    assert.equal(url.origin, 'https://lan.example')
    assert.equal(url.pathname, '/api/session-artifacts.raw')
    assert.equal(url.searchParams.get('path'), '/remote/out.txt')
    assert.equal(url.searchParams.get('name'), 'out.txt')
    assert.equal(url.searchParams.get('disposition'), 'inline')
    assert.equal(url.searchParams.get('sessionId'), 'session-1')
    assert.equal(url.searchParams.get('hostId'), 'host-1')
  } finally {
    if (previous === undefined) delete globalThis.document
    else globalThis.document = previous
  }
})

test('a local raw artifact URL omits empty scope parameters', () => {
  const previous = globalThis.document
  globalThis.document = { baseURI: 'https://gui.example/' }
  try {
    const url = new URL(rawUrl(artifact, 'attachment', 'https://lan.example', {
      sessionId: 'session-1',
      hostId: null
    }))
    assert.equal(url.searchParams.get('sessionId'), 'session-1')
    assert.equal(url.searchParams.has('hostId'), false)
  } finally {
    if (previous === undefined) delete globalThis.document
    else globalThis.document = previous
  }
})

test('the native file address names the execution host only when remote', () => {
  assert.equal(
    artifactFileAddress('session-1', '/remote/out.txt', 'host-1'),
    'dsh-resource://file/session/session-1//remote/out.txt?host=host-1'
  )
  assert.equal(
    artifactFileAddress('session-1', '/remote/out.txt'),
    'dsh-resource://file/session/session-1//remote/out.txt'
  )
})

test('Quick Look cache keys keep same paths on different Sessions and hosts apart', () => {
  const local = { element: null, path: '/work/out.txt', name: 'out.txt' }
  const sessionA = { ...local, sessionId: 'session-a' }
  const sessionB = { ...local, sessionId: 'session-b' }
  const hostA = { ...sessionA, hostId: 'host-a' }
  const hostB = { ...sessionA, hostId: 'host-b' }
  assert.notEqual(quickLookCacheKey(sessionA), quickLookCacheKey(sessionB))
  assert.notEqual(quickLookCacheKey(hostA), quickLookCacheKey(hostB))
  assert.notEqual(quickLookCacheKey(local), quickLookCacheKey(sessionA))
  assert.equal(
    quickLookCacheKey({ element: null, provided: true, path: '', name: 'x', attachment: { attachmentId: 'a' }, inlineUrl: '', downloadUrl: '' }),
    'attachment:a'
  )
})
