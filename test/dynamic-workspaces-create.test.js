/**
 * Unit tests for the Dynamic Workspaces row "New session in this folder"
 * flow on DSH 0.4.
 *
 * ClientSessions.create accepts workspaceId or cwd, not both. The browser
 * therefore creates the Session with the row's cwd (so the folder is kept),
 * names the Workspace default preset explicitly, and asks the plugin Host to
 * attach the created Session to its Workspace through the public
 * Workspace.attachSession() API.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  SESSION_ATTACH_ROUTE,
  attachSessionToWorkspace,
  createDynamicSessionForRow,
  openDynamicSession
} from '../src/browser/dynamic-workspaces/session-actions.ts'
import { ATTACH_ROUTE, installDynamicWorkspacesHost } from '../src/features/dynamic-workspaces/host.ts'

const appUrl = (relative) => `https://gui.test/${relative}`

/** Collect the browser create/attach calls in order. */
function rowDeps(options = {}) {
  const events = []
  const creates = []
  const attaches = []
  const presetLookups = []
  const notifications = []
  const attachResults = Array.isArray(options.attachResults) ? [...options.attachResults] : null
  class FakeParentSessions {
    constructor() {
      this.sessionId = options.sessionId ?? 'session-new'
    }
    async create(request) {
      if (!(this instanceof FakeParentSessions)) {
        throw new TypeError('Session create must be called on its service receiver')
      }
      creates.push(request)
      events.push(['create', request])
      return this.sessionId
    }
  }
  const deps = {
    parentSessions: new Proxy(new FakeParentSessions(), {}),
    resolveWorkspacePreset: async (workspaceId) => {
      presetLookups.push(workspaceId)
      return options.preset === undefined ? 'creator' : options.preset
    },
    attachSession: async (sessionId, workspaceId) => {
      attaches.push([sessionId, workspaceId])
      events.push(['attach', sessionId, workspaceId])
      const result = attachResults === null
        ? (options.attached === undefined ? true : options.attached)
        : attachResults.length > 0 ? attachResults.shift() : false
      if (result === 'throw') throw new Error('attach unavailable')
      return result
    },
    notifyAttachFailed: () => {
      notifications.push('attach-failed')
      events.push(['notify', 'attach-failed'])
    }
  }
  return { deps, events, creates, attaches, presetLookups, notifications }
}

test('workspace + cwd creates in that folder, names the workspace preset, then attaches', async () => {
  const harness = rowDeps()
  const id = await createDynamicSessionForRow(harness.deps, {
    workspaceId: 'workspace-1',
    cwd: '/repo/feature-folder'
  })
  assert.equal(id, 'session-new')
  assert.deepEqual(harness.creates, [{ cwd: '/repo/feature-folder', agentPreset: 'creator' }])
  assert.deepEqual(harness.attaches, [['session-new', 'workspace-1']])
  assert.deepEqual(harness.events.map((entry) => entry[0]), ['create', 'attach'])
  assert.deepEqual(harness.presetLookups, ['workspace-1'])
  assert.deepEqual(harness.notifications, [])
})

test('a workspace without an override leaves the global default and still preserves folder + membership', async () => {
  const harness = rowDeps({ preset: null })
  await createDynamicSessionForRow(harness.deps, {
    workspaceId: 'workspace-1',
    cwd: '/repo/feature-folder'
  })
  assert.deepEqual(harness.creates, [{ cwd: '/repo/feature-folder' }])
  assert.deepEqual(harness.attaches, [['session-new', 'workspace-1']])
})

test('a workspace row without cwd creates through workspaceId and does not attach twice', async () => {
  const harness = rowDeps()
  await createDynamicSessionForRow(harness.deps, { workspaceId: 'workspace-1', cwd: null })
  assert.deepEqual(harness.creates, [{ workspaceId: 'workspace-1', agentPreset: 'creator' }])
  assert.deepEqual(harness.attaches, [])
})

test('an ungrouped cwd-only row creates in the folder without preset lookup or attach', async () => {
  const harness = rowDeps()
  await createDynamicSessionForRow(harness.deps, { workspaceId: null, cwd: '/repo/free-folder' })
  assert.deepEqual(harness.creates, [{ cwd: '/repo/free-folder' }])
  assert.deepEqual(harness.attaches, [])
  assert.deepEqual(harness.presetLookups, [])
})

test('a first attach failure is retried once and succeeds without notifying', async () => {
  const harness = rowDeps({ attachResults: [false, true] })
  assert.equal(await createDynamicSessionForRow(harness.deps, {
    workspaceId: 'workspace-1',
    cwd: '/repo/feature-folder'
  }), 'session-new')
  assert.deepEqual(harness.attaches, [
    ['session-new', 'workspace-1'],
    ['session-new', 'workspace-1']
  ])
  assert.deepEqual(harness.notifications, [])
})

test('a final attach failure notifies and still returns and opens the created Session', async () => {
  const harness = rowDeps({ attachResults: [false, false] })
  const id = await createDynamicSessionForRow(harness.deps, {
    workspaceId: 'workspace-1',
    cwd: '/repo/feature-folder'
  })
  assert.equal(id, 'session-new')
  assert.equal(harness.attaches.length, 2)
  assert.deepEqual(harness.notifications, ['attach-failed'])
  const opened = []
  const fallbackCalls = []
  openDynamicSession({ openSession: (sessionId) => opened.push(sessionId) }, id, () => fallbackCalls.push('fallback'))
  assert.deepEqual(opened, ['session-new'])
  assert.deepEqual(fallbackCalls, [])
})

test('a rejected attach is retried and after final failure notifies but keeps the Session', async () => {
  const harness = rowDeps({ attachResults: ['throw', 'throw'] })
  assert.equal(await createDynamicSessionForRow(harness.deps, {
    workspaceId: 'workspace-1',
    cwd: '/repo/feature-folder'
  }), 'session-new')
  assert.equal(harness.attaches.length, 2)
  assert.deepEqual(harness.notifications, ['attach-failed'])
})

test('a preset lookup failure falls back to the global default', async () => {
  const harness = rowDeps()
  harness.deps.resolveWorkspacePreset = async () => { throw new Error('roster unavailable') }
  await createDynamicSessionForRow(harness.deps, {
    workspaceId: 'workspace-1',
    cwd: '/repo/feature-folder'
  })
  assert.deepEqual(harness.creates, [{ cwd: '/repo/feature-folder' }])
  assert.deepEqual(harness.attaches, [['session-new', 'workspace-1']])
})

test('a row with neither workspaceId nor cwd is refused', async () => {
  const harness = rowDeps()
  await assert.rejects(() => createDynamicSessionForRow(harness.deps, { workspaceId: null, cwd: null }))
  assert.deepEqual(harness.creates, [])
  assert.deepEqual(harness.notifications, [])
})

test('attachSessionToWorkspace posts the Session and Workspace to the plugin route', async () => {
  const calls = []
  const ok = await attachSessionToWorkspace(appUrl, 'session-1', 'workspace-1', async (url, init) => {
    calls.push({ url, init })
    return { ok: true }
  })
  assert.equal(ok, true)
  assert.equal(SESSION_ATTACH_ROUTE, 'api/power-suite.session-attach')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, `https://gui.test/${SESSION_ATTACH_ROUTE}`)
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.credentials, 'same-origin')
  assert.deepEqual(JSON.parse(calls[0].init.body), { sessionId: 'session-1', workspaceId: 'workspace-1' })
})

test('attachSessionToWorkspace reports a refused or failed attach without throwing', async () => {
  assert.equal(await attachSessionToWorkspace(appUrl, 'session-1', 'workspace-1', async () => ({ ok: false })), false)
  assert.equal(await attachSessionToWorkspace(appUrl, 'session-1', 'workspace-1', async () => { throw new Error('offline') }), false)
})

/** Fake Host context capturing the registered plugin routes. */
function hostHarness(workspace, options = {}) {
  const routes = new Map()
  const ctx = {
    effect(setup) {
      return setup()
    },
    connection: {
      fetch: {
        register(route) {
          routes.set(route.path, route)
          return async () => {}
        }
      }
    },
    workspaceRegistry: {
      get(id) {
        return id === 'workspace-1' ? workspace : undefined
      }
    },
    sessionQuery: {
      readSession: async (sessionId) => {
        if (options.readSession !== undefined) return options.readSession(sessionId)
        return { session: { cwd: '/work' }, events: [] }
      }
    }
  }
  installDynamicWorkspacesHost(ctx)
  return { routes, ctx }
}

/** POST one JSON object to a captured route. */
function postJson(route, body) {
  return route.fetch(new Request(`http://localhost${route.path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  }))
}

test('the Host attach route attaches the exact Session through the public Workspace API', async () => {
  const attached = []
  const workspace = { id: 'workspace-1', async attachSession(sessionId) { attached.push(sessionId) } }
  const { routes } = hostHarness(workspace)
  const route = routes.get(ATTACH_ROUTE)
  assert.ok(route, 'attach route is registered')
  assert.equal(ATTACH_ROUTE, '/api/power-suite.session-attach')
  assert.deepEqual(route.methods, ['POST'])
  const response = await postJson(route, { sessionId: 'session-1', workspaceId: 'workspace-1' })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { sessionId: 'session-1', workspaceId: 'workspace-1' })
  assert.deepEqual(attached, ['session-1'])
})

test('the Host attach route refuses an unknown Workspace and invalid bodies', async () => {
  const attached = []
  const workspace = { id: 'workspace-1', async attachSession(sessionId) { attached.push(sessionId) } }
  const { routes } = hostHarness(workspace)
  const route = routes.get(ATTACH_ROUTE)
  const missing = await postJson(route, { sessionId: 'session-1', workspaceId: 'missing' })
  assert.equal(missing.status, 404)
  assert.equal((await missing.json()).code, 'workspace-not-found')
  const bad = await postJson(route, { sessionId: '', workspaceId: 'workspace-1' })
  assert.equal(bad.status, 400)
  assert.equal(attached.length, 0)
})

test('the Host attach route maps an already-owned Session to 409', async () => {
  const workspace = {
    id: 'workspace-1',
    async attachSession() {
      const error = new Error('owned by another workspace')
      error.code = 'WORKSPACE_SESSION_OWNED'
      throw error
    }
  }
  const { routes } = hostHarness(workspace)
  const response = await postJson(routes.get(ATTACH_ROUTE), {
    sessionId: 'session-1',
    workspaceId: 'workspace-1'
  })
  assert.equal(response.status, 409)
  assert.equal((await response.json()).code, 'session-owned')
})

test('the Host attach route refuses an unknown Session before attach', async () => {
  const attached = []
  const workspace = {
    id: 'workspace-1',
    async attachSession(sessionId) {
      attached.push(sessionId)
    }
  }
  const missing = new Error('Session not found')
  missing.code = 'SESSION_QUERY_SESSION_NOT_FOUND'
  const { routes } = hostHarness(workspace, {
    readSession: async () => {
      throw missing
    }
  })
  const response = await postJson(routes.get(ATTACH_ROUTE), {
    sessionId: 'missing-session',
    workspaceId: 'workspace-1'
  })
  assert.equal(response.status, 404)
  assert.equal((await response.json()).code, 'session-not-found')
  assert.deepEqual(attached, [])
})

test('the Host attach route enforces the body cap in bytes, including multi-byte JSON', async () => {
  const attached = []
  const workspace = {
    id: 'workspace-1',
    async attachSession(sessionId) {
      attached.push(sessionId)
    }
  }
  const { routes } = hostHarness(workspace)
  const route = routes.get(ATTACH_ROUTE)
  const oversized = await postJson(route, {
    sessionId: 'session-1',
    workspaceId: 'workspace-1',
    padding: 'a'.repeat(90 * 1024)
  })
  assert.equal(oversized.status, 413)
  const json = JSON.stringify({
    sessionId: 'session-1',
    workspaceId: 'workspace-1',
    padding: '你'.repeat(30_000)
  })
  assert.ok(json.length < 64 * 1024, 'the multi-byte body is under the cap in UTF-16 units')
  assert.ok(Buffer.byteLength(json, 'utf8') > 64 * 1024, 'the multi-byte body exceeds the cap in bytes')
  const multibyte = await route.fetch(new Request(`http://localhost${route.path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: json
  }))
  assert.equal(multibyte.status, 413)
  assert.deepEqual(attached, [])
  const allowed = await postJson(route, {
    sessionId: 'session-1',
    workspaceId: 'workspace-1',
    padding: '你'.repeat(10_000)
  })
  assert.equal(allowed.status, 200)
  assert.deepEqual(attached, ['session-1'])
})
