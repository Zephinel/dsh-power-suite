/**
 * Host route tests for Session artifacts on DSH 0.4.
 *
 * A Session may run on a remote execution host. Workspace file routes must
 * address that host through workspaceFiles.scopeOf()/stat()/readBytes() and a
 * WorkspaceLocation instead of reading the local filesystem. Local Sessions
 * and the old composition without workspaceFiles keep using ctx.fs.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  LIST_ROUTE,
  PREVIEW_ROUTE,
  RAW_ROUTE
} from '../src/features/session-artifacts/artifact-index.ts'
import { installSessionArtifacts } from '../src/features/session-artifacts/host.ts'

const encoder = new TextEncoder()

/** A deliverables event that folds into one workspace artifact row. */
function artifactEvent(path) {
  return {
    seq: 1,
    type: 'deliverables/presented',
    data: {
      turn: 1,
      callId: 'call-1',
      files: [{ path, description: 'Remote artifact' }]
    }
  }
}

/** A Session snapshot for readSession(). */
function sessionSnapshot(cwd, path) {
  return {
    session: { cwd },
    inheritedEventCount: 0,
    events: [artifactEvent(path)]
  }
}

/** A local filesystem stub recording every call. */
function localFs(path, bytes = 'hello') {
  const calls = []
  return {
    calls,
    resolve: async (value, options) => { calls.push(['resolve', value, options]); return { targetKey: path } },
    stat: async (target, signal) => { calls.push(['stat', target, signal]); return { type: 'file', size: encoder.encode(bytes).byteLength } },
    readBytes: async (target, signal, maxBytes) => { calls.push(['readBytes', target, signal, maxBytes]); return encoder.encode(bytes) },
    readByteRange: async (target, range, signal) => { calls.push(['readByteRange', target, range, signal]); return encoder.encode(bytes).slice(range.offset, range.offset + range.length) }
  }
}

/** A workspaceFiles service stub for one execution-host Session. */
function remoteWorkspaceFiles(bytes = 'hello', options = {}) {
  const calls = []
  const scope = { sessionId: 'session-1', roots: [{ host: { kind: 'exec-host', id: 'host-1' }, rootDir: '/remote' }] }
  return {
    calls,
    scopeOf: async (sessionId, signal) => { calls.push(['scopeOf', sessionId, signal]); return scope },
    stat: async (receivedScope, location, signal) => {
      calls.push(['stat', receivedScope, location, signal])
      if (options.statError !== undefined) throw options.statError
      return { absolutePath: location.path, version: 'v1', bytes: encoder.encode(bytes).byteLength }
    },
    readBytes: async (receivedScope, location, readOptions, signal) => {
      calls.push(['readBytes', receivedScope, location, readOptions, signal])
      if (options.readError !== undefined) throw options.readError
      const data = encoder.encode(bytes)
      const range = readOptions?.range
      return {
        absolutePath: location.path,
        version: 'v1',
        bytes: data.byteLength,
        offset: range?.offset ?? 0,
        data: range === undefined ? data : data.slice(range.offset ?? 0, (range.offset ?? 0) + (range.length ?? data.byteLength)),
        eof: true
      }
    }
  }
}

/** Fake Host context wiring one Session snapshot and optional services. */
function hostHarness(options = {}) {
  const routes = new Map()
  const fs = options.fs ?? localFs('/local/out.txt')
  const ctx = {
    effect(setup) { return setup() },
    connection: {
      fetch: {
        register(route) {
          routes.set(route.path, route)
          return async () => {}
        }
      }
    },
    sessionQuery: {
      readSession: async () => options.snapshot ?? sessionSnapshot('/local', '/local/out.txt')
    },
    webServer: { getOrigin: () => 'http://host.example' },
    fs,
    get(name) {
      if (name === 'workspaceFiles') return options.workspaceFiles
      return undefined
    }
  }
  installSessionArtifacts(ctx)
  return { routes, fs, workspaceFiles: options.workspaceFiles }
}

const request = (route, query) => route.fetch(new Request(`http://localhost${route.path}?${query}`))

test('list resolves a remote Session through workspaceFiles and reports its hostId', async () => {
  const workspaceFiles = remoteWorkspaceFiles()
  const local = localFs('/remote/out.txt')
  const { routes } = hostHarness({
    snapshot: sessionSnapshot('/remote', '/remote/out.txt'),
    workspaceFiles,
    fs: local
  })
  const response = await request(routes.get(LIST_ROUTE), 'sessionId=session-1&hostId=host-1')
  assert.equal(response.status, 200)
  const payload = await response.json()
  assert.equal(payload.hostId, 'host-1')
  assert.equal(payload.artifacts.length, 1)
  assert.equal(payload.artifacts[0].missing, false)
  assert.equal(payload.artifacts[0].size, 5)
  assert.deepEqual(workspaceFiles.calls[0].slice(0, 2), ['scopeOf', 'session-1'])
  const statCall = workspaceFiles.calls.find((call) => call[0] === 'stat')
  assert.deepEqual(statCall[2], { path: '/remote/out.txt', hostId: 'host-1' })
  assert.equal(local.calls.length, 0, 'remote list must not touch the local filesystem')
})

test('raw serves remote bytes through workspaceFiles.readBytes with hostId', async () => {
  const workspaceFiles = remoteWorkspaceFiles()
  const local = localFs('/remote/out.txt')
  const { routes } = hostHarness({
    snapshot: sessionSnapshot('/remote', '/remote/out.txt'),
    workspaceFiles,
    fs: local
  })
  const response = await request(routes.get(RAW_ROUTE), 'path=%2Fremote%2Fout.txt&name=out.txt&disposition=inline&sessionId=session-1&hostId=host-1')
  assert.equal(response.status, 200)
  assert.equal(await response.text(), 'hello')
  const readCall = workspaceFiles.calls.find((call) => call[0] === 'readBytes')
  assert.deepEqual(readCall[2], { path: '/remote/out.txt', hostId: 'host-1' })
  assert.equal(local.calls.length, 0, 'remote raw must not touch the local filesystem')
})

test('preview derives the remote host from sessionId and reads the bounded range remotely', async () => {
  const workspaceFiles = remoteWorkspaceFiles()
  const local = localFs('/remote/out.txt')
  const { routes } = hostHarness({
    snapshot: sessionSnapshot('/remote', '/remote/out.txt'),
    workspaceFiles,
    fs: local
  })
  const response = await request(routes.get(PREVIEW_ROUTE), 'path=%2Fremote%2Fout.txt&name=out.txt&sessionId=session-1')
  assert.equal(response.status, 200)
  const payload = await response.json()
  assert.equal(payload.kind, 'text')
  assert.equal(payload.text, 'hello')
  const statCall = workspaceFiles.calls.find((call) => call[0] === 'stat')
  assert.deepEqual(statCall[2], { path: '/remote/out.txt', hostId: 'host-1' })
  const readCall = workspaceFiles.calls.find((call) => call[0] === 'readBytes')
  assert.deepEqual(readCall[2], { path: '/remote/out.txt', hostId: 'host-1' })
  assert.deepEqual(readCall[3], { range: { offset: 0, length: 16384 } })
  assert.equal(local.calls.length, 0, 'remote preview must not touch the local filesystem')
})

test('local list and raw keep using ctx.fs when no workspaceFiles service is mounted', async () => {
  const local = localFs('/local/out.txt')
  const { routes } = hostHarness({
    snapshot: sessionSnapshot('/local', '/local/out.txt'),
    fs: local
  })
  const list = await request(routes.get(LIST_ROUTE), 'sessionId=session-1')
  assert.equal(list.status, 200)
  const listPayload = await list.json()
  assert.equal(listPayload.hostId, null)
  assert.equal(listPayload.artifacts[0].size, 5)
  const raw = await request(routes.get(RAW_ROUTE), 'path=%2Flocal%2Fout.txt&name=out.txt&disposition=inline&sessionId=session-1')
  assert.equal(raw.status, 200)
  assert.equal(await raw.text(), 'hello')
  assert.ok(local.calls.filter((call) => call[0] === 'stat').length >= 2)
  assert.ok(local.calls.some((call) => call[0] === 'readBytes'))
})

test('a hostId not authorized for the Session is refused before any read', async () => {
  const workspaceFiles = remoteWorkspaceFiles()
  const local = localFs('/remote/out.txt')
  const { routes } = hostHarness({
    snapshot: sessionSnapshot('/remote', '/remote/out.txt'),
    workspaceFiles,
    fs: local
  })
  const response = await request(routes.get(PREVIEW_ROUTE), 'path=%2Fremote%2Fout.txt&name=out.txt&sessionId=session-1&hostId=other-host')
  assert.equal(response.status, 403)
  assert.equal(workspaceFiles.calls.some((call) => call[0] === 'stat' || call[0] === 'readBytes'), false)
  assert.equal(local.calls.length, 0)
})

test('a hostId without the workspaceFiles service is refused without a local read', async () => {
  const local = localFs('/remote/out.txt')
  const { routes } = hostHarness({
    snapshot: sessionSnapshot('/remote', '/remote/out.txt'),
    fs: local
  })
  const response = await request(routes.get(RAW_ROUTE), 'path=%2Fremote%2Fout.txt&name=out.txt&disposition=inline&sessionId=session-1&hostId=host-1')
  assert.equal(response.status, 503)
  assert.equal(local.calls.length, 0)
})

test('raw preserves a POSIX filename containing a literal backslash', async () => {
  const path = '/remote/a\\b.txt'
  const workspaceFiles = remoteWorkspaceFiles()
  const local = localFs(path)
  const { routes } = hostHarness({
    snapshot: sessionSnapshot('/remote', path),
    workspaceFiles,
    fs: local
  })
  const query = new URLSearchParams({
    path,
    disposition: 'inline',
    sessionId: 'session-1',
    hostId: 'host-1'
  }).toString()
  const response = await request(routes.get(RAW_ROUTE), query)
  assert.equal(response.status, 200)
  const disposition = response.headers.get('content-disposition') ?? ''
  assert.match(disposition, /filename="a_b\.txt"/)
  assert.match(disposition, /filename\*=UTF-8''a%5Cb\.txt/)
})

test('list propagates a host-unavailable failure instead of reporting missing rows', async () => {
  const error = Object.assign(new Error('execution host unavailable'), { code: 'workspace-file/host-unavailable' })
  const workspaceFiles = remoteWorkspaceFiles('hello', { statError: error })
  const local = localFs('/remote/out.txt')
  const { routes } = hostHarness({
    snapshot: sessionSnapshot('/remote', '/remote/out.txt'),
    workspaceFiles,
    fs: local
  })
  const response = await request(routes.get(LIST_ROUTE), 'sessionId=session-1&hostId=host-1')
  assert.equal(response.status, 503)
  assert.equal((await response.json()).code, 'host-unavailable')
  assert.equal(local.calls.length, 0)
})

test('list propagates a host-authorization failure instead of reporting missing rows', async () => {
  const error = Object.assign(new Error('host not authorized'), { code: 'workspace-file/host-not-authorized' })
  const workspaceFiles = remoteWorkspaceFiles('hello', { statError: error })
  const local = localFs('/remote/out.txt')
  const { routes } = hostHarness({
    snapshot: sessionSnapshot('/remote', '/remote/out.txt'),
    workspaceFiles,
    fs: local
  })
  const response = await request(routes.get(LIST_ROUTE), 'sessionId=session-1&hostId=host-1')
  assert.equal(response.status, 403)
  assert.equal((await response.json()).code, 'host-not-authorized')
  assert.equal(local.calls.length, 0)
})

test('list still marks a genuinely missing remote file as missing', async () => {
  const error = Object.assign(new Error('missing'), { code: 'workspace-file/not-found' })
  const workspaceFiles = remoteWorkspaceFiles('hello', { statError: error })
  const { routes } = hostHarness({
    snapshot: sessionSnapshot('/remote', '/remote/out.txt'),
    workspaceFiles,
    fs: localFs('/remote/out.txt')
  })
  const response = await request(routes.get(LIST_ROUTE), 'sessionId=session-1&hostId=host-1')
  assert.equal(response.status, 200)
  const payload = await response.json()
  assert.equal(payload.artifacts[0].missing, true)
  assert.equal(payload.artifacts[0].size, undefined)
})
