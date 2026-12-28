import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  STORE_VERSION,
  createPresetStore,
  emptyState,
  parseState,
  presetOf,
  serializeState,
  shouldApplyPreset,
  storePath,
  withPreset
} from '../src/features/workspace-presets/store.ts'
import {
  applyWorkspaceDefault,
  installWorkspacePresets,
  resolveWorkspaceForSession
} from '../src/features/workspace-presets/host.ts'

test('missing, malformed, or wrong-version state reads as empty', () => {
  assert.deepEqual(parseState(''), emptyState())
  assert.deepEqual(parseState('not json'), emptyState())
  assert.deepEqual(parseState('null'), emptyState())
  assert.deepEqual(parseState(JSON.stringify({ version: 99, workspaces: { a: 'x' } })), emptyState())
  assert.deepEqual(parseState(JSON.stringify({ workspaces: { a: 'x' } })), emptyState())
})

test('parsing keeps only usable entries', () => {
  const parsed = parseState(JSON.stringify({
    version: STORE_VERSION,
    workspaces: { a: 'standard', b: '', c: 3, '': 'creator' }
  }))
  assert.deepEqual(parsed.workspaces, { a: 'standard' })
})

test('serialization round-trips', () => {
  const state = withPreset(emptyState(), 'workspace-1', 'creator')
  assert.deepEqual(parseState(serializeState(state)), state)
})

test('a preset can be stored, replaced, and cleared', () => {
  let state = emptyState()
  assert.equal(presetOf(state, 'w1'), null)
  const set = withPreset(state, 'w1', 'creator')
  assert.equal(presetOf(set, 'w1'), 'creator')
  assert.equal(withPreset(set, 'w1', 'creator'), set)
  const replaced = withPreset(set, 'w1', 'standard')
  assert.equal(presetOf(replaced, 'w1'), 'standard')
  assert.equal(presetOf(withPreset(replaced, 'w1', null), 'w1'), null)
  const empty = emptyState()
  assert.equal(withPreset(empty, 'w1', null), empty)
})

test('application only replaces a default-composed session', () => {
  assert.equal(shouldApplyPreset({ current: null, globalDefault: 'standard', target: 'creator' }), true)
  assert.equal(shouldApplyPreset({ current: 'standard', globalDefault: 'standard', target: 'creator' }), true)
  assert.equal(shouldApplyPreset({ current: 'creator', globalDefault: 'standard', target: 'creator' }), false)
  assert.equal(shouldApplyPreset({ current: 'ptc', globalDefault: 'standard', target: 'creator' }), false)
  assert.equal(shouldApplyPreset({ current: 'standard', globalDefault: 'creator', target: 'creator' }), false)
  assert.equal(shouldApplyPreset({ current: 'standard', globalDefault: 'standard', target: null }), false)
  assert.equal(shouldApplyPreset({ current: 'standard', globalDefault: 'standard', target: '' }), false)
})

test('the store persists values across instances and clears durably', async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'power-suite-presets-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const store = createPresetStore(home)
  assert.equal(await store.get('w1'), null)
  assert.equal(await store.set('w1', 'creator'), 'creator')
  assert.equal(await store.get('w1'), 'creator')
  const reopened = createPresetStore(home)
  assert.equal(await reopened.get('w1'), 'creator')
  const text = await readFile(storePath(home), 'utf8')
  assert.deepEqual(JSON.parse(text), { version: STORE_VERSION, workspaces: { w1: 'creator' } })
  assert.equal(await reopened.set('w1', null), null)
  assert.equal(await createPresetStore(home).get('w1'), null)
})

test('concurrent writes serialize without losing entries', async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'power-suite-presets-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const store = createPresetStore(home)
  await Promise.all([
    store.set('w1', 'creator'),
    store.set('w2', 'standard'),
    store.set('w3', 'ptc')
  ])
  const reopened = createPresetStore(home)
  assert.equal(await reopened.get('w1'), 'creator')
  assert.equal(await reopened.get('w2'), 'standard')
  assert.equal(await reopened.get('w3'), 'ptc')
})

test('a corrupt file starts empty instead of failing', async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'power-suite-presets-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const file = storePath(home)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, '{ broken', 'utf8')
  const store = createPresetStore(home)
  assert.equal(await store.get('w1'), null)
  assert.equal(await store.set('w1', 'creator'), 'creator')
})

/** Temporary DSH_HOME for the installer tests that construct their own store. */
async function withPresetHome(t) {
  const previousHome = process.env.DSH_HOME
  const home = await mkdtemp(path.join(os.tmpdir(), 'power-suite-presets-'))
  process.env.DSH_HOME = home
  t.after(async () => {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await rm(home, { recursive: true, force: true })
  })
  return { home, store: createPresetStore(home) }
}

/** Minimal installer context capturing the agent/created handler and disposers. */
function installerHarness({ membership, selected, live, agents }) {
  const handlers = new Map()
  const cleanups = []
  const ctx = {
    effect: callback => {
      const cleanup = callback()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    },
    on: (event, handler) => { handlers.set(event, handler) },
    connection: { fetch: { register: () => () => {} } },
    agents: {
      get: id => agents.get.get(id),
      turnBoundaryOf: () => ({ lastTurn: live.lastTurn })
    },
    agentPresets: {
      presetForSession: () => 'standard',
      defaultId: 'standard',
      select: async (agent, target) => {
        selected.push([agent, target])
        return target
      }
    },
    workspaceRegistry: {
      get: () => ({}),
      resolveBySession: id => membership.map.get(id)
    },
    get: () => undefined
  }
  return {
    ctx,
    handlers,
    dispose: () => {
      for (const cleanup of cleanups.reverse()) cleanup()
      cleanups.length = 0
    }
  }
}

test('workspace membership is the only preset target', async () => {
  const memberWorkspace = { id: 'workspace-member' }
  const registry = {
    resolveBySession: id => id === 'session-1' ? memberWorkspace : undefined
  }
  assert.equal(await resolveWorkspaceForSession(registry, 'session-1'), memberWorkspace)
  assert.equal(await resolveWorkspaceForSession(registry, 'session-2'), undefined)
})

test('applies the preset of the Workspace that accounts the Session', async (t) => {
  const { store } = await withPresetHome(t)
  await store.set('workspace-member', 'creator')
  const selected = []
  const agent = { session: { id: 'session-1', header: { cwd: '/shared' } } }
  const ctx = {
    agents: { get: () => agent, turnBoundaryOf: () => ({ lastTurn: 0 }) },
    workspaceRegistry: {
      resolveBySession: id => id === 'session-1' ? { id: 'workspace-member' } : undefined
    },
    agentPresets: {
      presetForSession: () => 'standard',
      defaultId: 'standard',
      select: async (agent, target) => {
        selected.push([agent, target])
        return target
      }
    }
  }
  await applyWorkspaceDefault(ctx, store, agent)
  assert.deepEqual(selected, [[agent, 'creator']])
})

test('an ungrouped Session is never assigned from a directory match', async (t) => {
  const { store } = await withPresetHome(t)
  await store.set('workspace-dir', 'creator')
  const selected = []
  const agent = { session: { id: 'session-ungrouped', header: { cwd: '/shared' } } }
  const ctx = {
    agents: { get: () => agent, turnBoundaryOf: () => ({ lastTurn: 0 }) },
    workspaceRegistry: {
      resolveBySession: () => undefined,
      findByMainDirectory: async () => [{ id: 'workspace-dir' }]
    },
    agentPresets: {
      presetForSession: () => 'standard',
      defaultId: 'standard',
      select: async (agent, target) => {
        selected.push([agent, target])
        return target
      }
    }
  }
  assert.equal(await applyWorkspaceDefault(ctx, store, agent), false)
  assert.deepEqual(selected, [])
})

test('a turn that starts while the lookup is pending wins over the default', async (t) => {
  const { store } = await withPresetHome(t)
  await store.set('workspace-member', 'creator')
  const selected = []
  let checks = 0
  const agent = { session: { id: 'session-1', header: { cwd: '/shared' } } }
  const ctx = {
    agents: {
      get: () => agent,
      turnBoundaryOf: () => ({ lastTurn: checks++ === 0 ? 0 : 1 })
    },
    workspaceRegistry: {
      resolveBySession: () => ({ id: 'workspace-member' })
    },
    agentPresets: {
      presetForSession: () => 'standard',
      defaultId: 'standard',
      select: async (targetAgent, target) => {
        selected.push([targetAgent, target])
        return target
      }
    }
  }
  await applyWorkspaceDefault(ctx, store, agent)
  assert.deepEqual(selected, [])
})

test('a replaced Agent is never selected', async (t) => {
  const { store } = await withPresetHome(t)
  await store.set('workspace-member', 'creator')
  const selected = []
  const agent = { session: { id: 'session-1', header: { cwd: '/shared' } } }
  const replacement = { session: { id: 'session-1', header: { cwd: '/shared' } } }
  const ctx = {
    agents: { get: () => replacement, turnBoundaryOf: () => ({ lastTurn: 0 }) },
    workspaceRegistry: { resolveBySession: () => ({ id: 'workspace-member' }) },
    agentPresets: {
      presetForSession: () => 'standard',
      defaultId: 'standard',
      select: async (targetAgent, target) => {
        selected.push([targetAgent, target])
        return target
      }
    }
  }
  await applyWorkspaceDefault(ctx, store, agent)
  assert.deepEqual(selected, [])
})

test('an inactive apply guard skips selection', async (t) => {
  const { store } = await withPresetHome(t)
  await store.set('workspace-member', 'creator')
  const selected = []
  const agent = { session: { id: 'session-1', header: { cwd: '/shared' } } }
  const ctx = {
    agents: { get: () => agent, turnBoundaryOf: () => ({ lastTurn: 0 }) },
    workspaceRegistry: { resolveBySession: () => ({ id: 'workspace-member' }) },
    agentPresets: {
      presetForSession: () => 'standard',
      defaultId: 'standard',
      select: async (targetAgent, target) => {
        selected.push([targetAgent, target])
        return target
      }
    }
  }
  await applyWorkspaceDefault(ctx, store, agent, () => false)
  assert.deepEqual(selected, [])
})

test('the installer applies a default when membership is already recorded', async (t) => {
  await withPresetHome(t)
  await createPresetStore(process.env.DSH_HOME).set('workspace-member', 'creator')
  const membership = { map: new Map([['session-1', { id: 'workspace-member' }]]) }
  const selected = []
  const live = { lastTurn: 0 }
  const agent = { session: { id: 'session-1', header: { cwd: '/shared' } } }
  const agents = { get: new Map([['session-1', agent]]) }
  const harness = installerHarness({ membership, selected, live, agents })
  installWorkspacePresets(harness.ctx)
  t.after(() => harness.dispose())
  await harness.handlers.get('agent/created')({ agent })
  assert.deepEqual(selected, [[agent, 'creator']])
})

test('the installer leaves an unconfirmed Session untouched without retrying', async (t) => {
  await withPresetHome(t)
  await createPresetStore(process.env.DSH_HOME).set('workspace-member', 'creator')
  const membership = { map: new Map() }
  const selected = []
  const live = { lastTurn: 0 }
  const agent = { session: { id: 'session-1', header: { cwd: '/shared' } } }
  const agents = { get: new Map([['session-1', agent]]) }
  const harness = installerHarness({ membership, selected, live, agents })
  installWorkspacePresets(harness.ctx)
  t.after(() => harness.dispose())
  await harness.handlers.get('agent/created')({ agent })
  assert.deepEqual(selected, [])
  membership.map.set('session-1', { id: 'workspace-member' })
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.deepEqual(selected, [])
})
