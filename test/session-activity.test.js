/**
 * Unit tests for the session-activity State Map projection.
 *
 * The old ledger's durable document, event listener, seed and route are gone:
 * last-activity is now a pure Session projection folded from the committed
 * event log. These tests cover the fold semantics (creation time, explicit
 * activity events, max time, fork-inherited prefix) and the installer.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ACTIVITY_EVENT_TYPES,
  NON_ACTIVITY_EVENT_TYPES,
  SESSION_ACTIVITY_KEY,
  SESSION_ACTIVITY_STATE_VERSION,
  ACTIVITY_BACKFILL_MAX_AGE_MS,
  backfillActivityProjection,
  installSessionActivity,
  isActivityBearingEvent,
  isActivityTime,
  isSyntheticSeedEvent,
  sessionActivityProjection,
  sessionActivityStateSchema,
  sessionActivityViewSchema
} from '../src/features/session-activity/host.ts'

test('the projection is keyed, versioned and exposes a numeric wire view', () => {
  assert.equal(SESSION_ACTIVITY_KEY, 'powerSuiteActivity')
  assert.equal(sessionActivityProjection.key, SESSION_ACTIVITY_KEY)
  assert.equal(sessionActivityProjection.stateVersion, SESSION_ACTIVITY_STATE_VERSION)
  assert.equal(sessionActivityProjection.stateSchema, sessionActivityStateSchema)
  assert.equal(sessionActivityProjection.wire.viewSchema, sessionActivityViewSchema)
  const state = sessionActivityProjection.init({ createdAt: 1_000 }, 0)
  assert.equal(sessionActivityProjection.wire.view(state), 1_000)
  assert.deepEqual(sessionActivityStateSchema.parse(state), state)
})

test('init starts from the Session creation time and tolerates a missing time', () => {
  assert.deepEqual(sessionActivityProjection.init({ createdAt: 1_000 }, 0), {
    lastActivityAt: 1_000, inheritedEventCount: 0
  })
  assert.deepEqual(sessionActivityProjection.init({}, 0), {
    lastActivityAt: 0, inheritedEventCount: 0
  })
  assert.deepEqual(sessionActivityProjection.init({ createdAt: 1_000 }, 4), {
    lastActivityAt: 1_000, inheritedEventCount: 4
  })
})

test('a newer activity-bearing event time advances the state', () => {
  const state = sessionActivityProjection.init({ createdAt: 1_000 }, 0)
  const event = { type: 'turn/start', seq: 0, time: 2_000 }
  const next = sessionActivityProjection.apply(state, event)
  assert.equal(next.lastActivityAt, 2_000)
  assert.equal(next.inheritedEventCount, 0)
  // An older or equal event keeps identity so the drive publishes nothing.
  assert.equal(sessionActivityProjection.apply(next, event), next)
  assert.equal(sessionActivityProjection.apply(next, { ...event, time: 1_500 }), next)
})

test('known non-activity/seed/unknown types and invalid times never advance', () => {
  const state = sessionActivityProjection.init({ createdAt: 1_000 }, 0)
  for (const type of [...NON_ACTIVITY_EVENT_TYPES, 'session/end-seed', 'future/unknown-event', '']) {
    assert.equal(sessionActivityProjection.apply(state, { type, seq: 0, time: 9_000 }), state, type)
  }
  assert.equal(sessionActivityProjection.apply(state, { type: 'turn/start', seq: 0, time: 0 }), state)
  assert.equal(sessionActivityProjection.apply(state, { type: 'turn/start', seq: 0, time: -1 }), state)
  assert.equal(sessionActivityProjection.apply(state, { type: 'turn/start', seq: 0 }), state)
})

test('every allowlisted activity type advances; the metadata set stays outside it', () => {
  const state = sessionActivityProjection.init({ createdAt: 1_000 }, 0)
  for (const type of ACTIVITY_EVENT_TYPES) {
    assert.equal(isActivityBearingEvent(type), true, type)
    const next = sessionActivityProjection.apply(state, { type, seq: 0, time: 2_000 })
    assert.equal(next.lastActivityAt, 2_000, type)
  }
  for (const type of NON_ACTIVITY_EVENT_TYPES) assert.equal(isActivityBearingEvent(type), false, type)
  assert.equal(isActivityTime(0), false)
  assert.equal(isActivityTime(Number.NaN), false)
  assert.equal(isSyntheticSeedEvent('session/end-seed'), true)
})

test('environment/change is activity-bearing and advances the projection', () => {
  assert.equal(isActivityBearingEvent('environment/change'), true)
  const state = sessionActivityProjection.init({ createdAt: 1_000 }, 0)
  const next = sessionActivityProjection.apply(state, { type: 'environment/change', seq: 1, time: 2_000 })
  assert.equal(next.lastActivityAt, 2_000)
})

test('a fork ignores the inherited event prefix and starts from its own creation time', () => {
  const state = sessionActivityProjection.init({ createdAt: 5_000 }, 3)
  assert.equal(sessionActivityProjection.apply(state, { type: 'turn/start', seq: 2, time: 9_000 }), state)
  const next = sessionActivityProjection.apply(state, { type: 'turn/start', seq: 3, time: 6_000 })
  assert.equal(next.lastActivityAt, 6_000)
  assert.equal(next.inheritedEventCount, 3)
})

test('installSessionActivity registers the projection and tolerates a missing service', async () => {
  let registered
  await installSessionActivity({
    sessionProjections: {
      register(definition) {
        registered = definition
        return Promise.resolve()
      }
    }
  })
  assert.equal(registered, sessionActivityProjection)
  await assert.doesNotReject(() => installSessionActivity({}))
})

test('a rejected projection registration is reported without sinking later installers', async () => {
  const warnings = []
  let effects = 0
  await installSessionActivity({
    sessionProjections: {
      register() {
        return Promise.reject(new Error('duplicate projection key'))
      }
    },
    effect() {
      effects += 1
      return () => {}
    },
    logger: { warn: (message) => warnings.push(message) },
    get() { return undefined }
  })
  assert.equal(effects, 0)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /duplicate projection key/)
})

test('the backfill writes the missing projection row for recent cold Sessions only', async () => {
  const now = 2_000_000_000_000
  const opened = []
  const written = []
  const writtenSubjects = []
  const reading = new Map([
    ['recent', { header: { id: 'recent', createdAt: now - 1000 }, inheritedEventCount: 2, getStates: () => ({ states: {}, meta: {} }) }],
    ['has-row', { header: { id: 'has-row', createdAt: now - 1000 }, inheritedEventCount: 0, getStates: () => ({ states: {}, meta: {} }) }],
    ['old-ver', { header: { id: 'old-ver', createdAt: now - 1000 }, inheritedEventCount: 0, getStates: () => ({ states: {}, meta: {} }) }],
    ['pinned-old', { header: { id: 'pinned-old', createdAt: now - ACTIVITY_BACKFILL_MAX_AGE_MS - 1 }, inheritedEventCount: 0, getStates: () => ({ states: {}, meta: {} }) }],
    ['old', { header: { id: 'old', createdAt: now - ACTIVITY_BACKFILL_MAX_AGE_MS - 1 }, inheritedEventCount: 0, getStates: () => ({ states: {}, meta: {} }) }],
    ['live', { header: { id: 'live', createdAt: now - 1000 }, inheritedEventCount: 0, getStates: () => ({ states: {}, meta: {} }) }],
  ])
  const records = ['recent', 'has-row', 'old-ver', 'pinned-old', 'old', 'live'].map(id => ({ header: { id, createdAt: reading.get(id).header.createdAt }, persisted: true, live: id === 'live' }))
  const ctx = {
    sessionQuery: { listSessions: async () => records },
    sessionProjections: { register: async () => ({}) },
    get(name) {
      if (name === 'sessionData') return { open: async (id) => { opened.push(id); return reading.get(id) } }
      if (name === 'sessionProjectionCache') return {
        checkpointRowsForHeader(header) {
          if (header.id === 'has-row') return { powerSuiteActivity: { ver: SESSION_ACTIVITY_STATE_VERSION, val: 1 } }
          if (header.id === 'old-ver') return { powerSuiteActivity: { ver: SESSION_ACTIVITY_STATE_VERSION - 1, val: 1 } }
          if (header.id === 'recent' || header.id === 'old' || header.id === 'pinned-old') return { sessionListMetadata: { val: { lastPromptAt: null } } }
          return undefined
        },
        write: async (session) => { written.push(session.id); writtenSubjects.push(session) }
      }
      if (name === 'sessions') return { get: () => undefined }
      return undefined
    }
  }
  const count = await backfillActivityProjection(ctx, now, new Set(['pinned-old']))
  assert.equal(count, 3)
  assert.deepEqual(written, ['recent', 'old-ver', 'pinned-old'])
  assert.deepEqual(opened, ['recent', 'old-ver', 'pinned-old'])
  const subject = writtenSubjects[0]
  assert.equal(subject.id, 'recent')
  assert.equal(subject.header.id, 'recent')
  assert.equal(subject.inheritedEventCount, 2)
  assert.equal(typeof subject.readonlyView().getStates, 'function')
})

test('the backfill writes the folded projection state it reads from the data view', async () => {
  const now = 2_000_000_000_000
  const state = { lastActivityAt: 1_900_000_000_000, inheritedEventCount: 2 }
  let writtenSnapshot
  const ctx = {
    sessionQuery: { listSessions: async () => [{ header: { id: 'one', createdAt: now - 1000 }, persisted: true, live: false }] },
    get(name) {
      if (name === 'sessionData') {
        return {
          open: async () => ({
            header: { id: 'one', createdAt: now - 1000 },
            inheritedEventCount: 2,
            getStates: () => ({
              states: { powerSuiteActivity: state },
              meta: { powerSuiteActivity: { stateVersion: SESSION_ACTIVITY_STATE_VERSION, seq: 5, registered: true, error: false } }
            })
          })
        }
      }
      if (name === 'sessionProjectionCache') {
        return {
          checkpointRowsForHeader: () => undefined,
          write: async (subject) => { writtenSnapshot = subject.readonlyView().getStates() }
        }
      }
      if (name === 'sessions') return { get: () => undefined }
      return undefined
    }
  }
  assert.equal(await backfillActivityProjection(ctx, now, new Set()), 1)
  assert.deepEqual(writtenSnapshot.states.powerSuiteActivity, state)
  assert.equal(writtenSnapshot.meta.powerSuiteActivity.stateVersion, SESSION_ACTIVITY_STATE_VERSION)
})

test('a disposed backfill fiber stops after the in-flight open and writes nothing', async () => {
  let checks = 0
  let opens = 0
  const ctx = {
    sessionQuery: { listSessions: async () => [{ header: { id: 'one', createdAt: Date.now() }, persisted: true, live: false }] },
    get(name) {
      if (name === 'sessionData') return { open: async () => { opens += 1; return { header: { id: 'one' }, inheritedEventCount: 0, getStates: () => ({ states: {}, meta: {} }) } } }
      if (name === 'sessionProjectionCache') return { checkpointRowsForHeader: () => undefined, write: async () => { throw new Error('cancelled write') } }
      if (name === 'sessions') return { get: () => undefined }
      return undefined
    }
  }
  // First check at the loop top lets the Session through; the next check after
  // the awaited open sees plugin disposal and breaks before cache.write.
  assert.equal(await backfillActivityProjection(ctx, Date.now(), new Set(), () => (++checks >= 2)), 0)
  assert.equal(opens, 1)
})

test('the backfill tolerates missing services and a failed listing', async () => {
  assert.equal(await backfillActivityProjection({}), 0)
  assert.equal(await backfillActivityProjection({
    sessionQuery: { listSessions: async () => { throw new Error('no list') } },
    get() { return undefined }
  }), 0)
})
