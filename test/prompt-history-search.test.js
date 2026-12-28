import assert from 'node:assert/strict'
import { test } from 'node:test'
import { installPromptHistory } from '../src/features/prompt-history/host.ts'
import {
  PROMPT_HISTORY_ROUTE,
  PROMPT_HISTORY_SEARCH_ROUTE
} from '../src/features/prompt-history/history.ts'
import {
  failedPromptHistorySearch,
  highlightPromptSnippet,
  idlePromptHistorySearch,
  loadingPromptHistorySearch,
  promptHistorySearchRequest,
  searchPromptHistory,
  settledPromptHistorySearch,
  visiblePromptHistorySearch
} from '../src/browser/prompt-history/cross-session.ts'

/**
 * Build a Host context that captures the prompt-history routes.
 * @param {object} [options] - fixture options.
 * @param {object | undefined} [options.sessionSearch] - optional Session search service.
 * @returns {{ searchRoute: object, listRoute: object }} registered routes.
 */
function hostWithSearch({ sessionSearch } = {}) {
  const routes = new Map()
  const ctx = {
    effect: (callback) => {
      const dispose = callback()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    connection: {
      fetch: {
        register: (definition) => {
          routes.set(definition.path, definition)
          return () => {}
        }
      }
    },
    get: (name) => (name === 'sessionSearch' ? sessionSearch : undefined),
    sessionQuery: {
      async readSession() {
        throw new Error('not used by the search route')
      }
    }
  }
  installPromptHistory(ctx)
  return {
    searchRoute: routes.get(PROMPT_HISTORY_SEARCH_ROUTE),
    listRoute: routes.get(PROMPT_HISTORY_ROUTE)
  }
}

/**
 * Serve one prompt-history search request.
 * @param {object} route - registered route definition.
 * @param {string} query - raw query string without the parameter name.
 * @returns {Promise<Response>} the route response.
 */
function search(route, query) {
  return route.fetch(new Request(`http://localhost${PROMPT_HISTORY_SEARCH_ROUTE}?query=${encodeURIComponent(query)}`))
}

/** Build one successful provider result. */
function providerHit(sessionId, title, snippet, highlights, seq = 3, time = 1_700_000_000_000) {
  const hit = {
    sessionId,
    match: { field: 'prompt', seq, time, snippet, highlights }
  }
  if (title !== undefined) hit.title = title
  return hit
}

test('search route asks only for prompt fields and maps highlighted hits', async () => {
  let call
  const service = {
    capabilities: () => ({ enabled: true, maxLimit: 100, indexedFields: ['title', 'prompt'] }),
    async search(query, options) {
      call = { query, options }
      return {
        items: [
          providerHit('session-a', 'Release notes', 'Write the release notes', [{ start: 6, end: 13 }]),
          providerHit('session-b', undefined, 'Release the build', [{ start: 0, end: 7 }], 9, 1_700_000_005_000)
        ],
        hasMore: true,
        complete: false
      }
    }
  }
  const { searchRoute } = hostWithSearch({ sessionSearch: service })
  const response = await search(searchRoute, '  release  ')
  assert.equal(response.status, 200)
  assert.deepEqual(call.query, { query: 'release', fields: ['prompt'] })
  assert.equal(call.options.signal.aborted, false)
  assert.deepEqual(await response.json(), {
    available: true,
    items: [
      {
        sessionId: 'session-a',
        title: 'Release notes',
        snippet: 'Write the release notes',
        highlights: [{ start: 6, end: 13 }],
        seq: 3,
        time: 1_700_000_000_000
      },
      {
        sessionId: 'session-b',
        snippet: 'Release the build',
        highlights: [{ start: 0, end: 7 }],
        seq: 9,
        time: 1_700_000_005_000
      }
    ],
    hasMore: true,
    complete: false
  })
})

test('search route rejects an empty query without calling the provider', async () => {
  let calls = 0
  const service = {
    capabilities: () => ({ enabled: true, maxLimit: 100, indexedFields: ['prompt'] }),
    async search() {
      calls += 1
      return { items: [], hasMore: false, complete: true }
    }
  }
  const { searchRoute } = hostWithSearch({ sessionSearch: service })
  for (const query of ['', '   ']) {
    const response = await search(searchRoute, query)
    assert.equal(response.status, 400)
    assert.deepEqual(await response.json(), { code: 'bad-request', message: 'query is required' })
  }
  assert.equal(calls, 0)
})

test('search route reports unavailable when no provider or disabled capabilities exist', async () => {
  const missing = hostWithSearch().searchRoute
  const missingResponse = await search(missing, 'needle')
  assert.equal(missingResponse.status, 200)
  assert.deepEqual(await missingResponse.json(), { available: false, items: [], hasMore: false, complete: false })

  let calls = 0
  const disabled = hostWithSearch({
    sessionSearch: {
      capabilities: () => ({ enabled: false, maxLimit: 100, indexedFields: [] }),
      async search() {
        calls += 1
        return { items: [], hasMore: false, complete: true }
      }
    }
  }).searchRoute
  const disabledResponse = await search(disabled, 'needle')
  assert.equal(disabledResponse.status, 200)
  assert.deepEqual(await disabledResponse.json(), { available: false, items: [], hasMore: false, complete: false })
  assert.equal(calls, 0)
})

test('search route maps provider failures to stable HTTP errors', async () => {
  const cases = [
    ['SESSION_SEARCH_SOURCE_UNAVAILABLE', 503, 'search-unavailable'],
    ['SESSION_SEARCH_DISABLED', 503, 'search-unavailable'],
    ['SESSION_SEARCH_CLOSED', 503, 'search-unavailable'],
    ['SESSION_SEARCH_INVALID_QUERY', 400, 'bad-request'],
    ['SESSION_SEARCH_INVALID_FILTER', 400, 'bad-request'],
    ['SESSION_SEARCH_INVALID_LIMIT', 400, 'bad-request'],
    ['SESSION_SEARCH_ABORTED', 499, 'aborted'],
    ['SESSION_SEARCH_INDEX_FAILED', 500, 'search-failed']
  ]
  for (const [providerCode, status, code] of cases) {
    const service = {
      capabilities: () => ({ enabled: true, maxLimit: 100, indexedFields: ['prompt'] }),
      async search() {
        const error = new Error(`provider failed: ${providerCode}`)
        error.code = providerCode
        throw error
      }
    }
    const { searchRoute } = hostWithSearch({ sessionSearch: service })
    const response = await search(searchRoute, 'needle')
    assert.equal(response.status, status, providerCode)
    const body = await response.json()
    assert.equal(body.code, code, providerCode)
    if (code === 'aborted') assert.equal(body.message, 'request aborted')
    else assert.ok(body.message.includes(providerCode), providerCode)
  }
})

test('search route drops hits that are not prompt matches', async () => {
  const service = {
    capabilities: () => ({ enabled: true, maxLimit: 100, indexedFields: ['prompt', 'response'] }),
    async search() {
      return {
        items: [
          { sessionId: 'answer-only', match: { field: 'response', seq: 2, time: 1, snippet: 'needle', highlights: [] } },
          providerHit('prompt-hit', 'Prompt', 'needle here', [{ start: 0, end: 6 }])
        ],
        hasMore: false,
        complete: true
      }
    }
  }
  const { searchRoute } = hostWithSearch({ sessionSearch: service })
  const response = await search(searchRoute, 'needle')
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.deepEqual(body.items, [
    {
      sessionId: 'prompt-hit',
      title: 'Prompt',
      snippet: 'needle here',
      highlights: [{ start: 0, end: 6 }],
      seq: 3,
      time: 1_700_000_000_000
    }
  ])
})

test('highlightPromptSnippet splits around valid spans and ignores invalid ones', () => {
  assert.deepEqual(highlightPromptSnippet('abcdef', [{ start: 1, end: 3 }]), [
    { text: 'a', hit: false },
    { text: 'bc', hit: true },
    { text: 'def', hit: false }
  ])
  assert.deepEqual(highlightPromptSnippet('abcdef', []), [{ text: 'abcdef', hit: false }])
  assert.deepEqual(highlightPromptSnippet('', [{ start: 0, end: 1 }]), [])
  assert.deepEqual(highlightPromptSnippet('abcdef', [
    { start: 4, end: 9 },
    { start: 1, end: 3 },
    { start: 2, end: 5 },
    { start: 3, end: 3 },
    { start: 'x', end: 2 }
  ]), [
    { text: 'a', hit: false },
    { text: 'bcdef', hit: true }
  ])
})

test('searchPromptHistory maps the Host payload and unavailable responses', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  try {
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init })
      return new Response(JSON.stringify({
        available: true,
        items: [{ sessionId: 's1', title: 'One', snippet: 'needle text', highlights: [{ start: 0, end: 6 }] }],
        hasMore: false,
        complete: true
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const appUrl = (relative) => new URL(relative, 'https://host.example/').href
    const controller = new AbortController()
    const result = await searchPromptHistory(appUrl, 'needle', controller.signal)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, 'https://host.example/api/prompt-history.search?query=needle')
    assert.equal(calls[0].init.credentials, 'same-origin')
    assert.equal(calls[0].init.signal, controller.signal)
    assert.deepEqual(result, {
      status: 'ready',
      items: [{ sessionId: 's1', title: 'One', snippet: 'needle text', highlights: [{ start: 0, end: 6 }] }],
      hasMore: false,
      complete: true
    })

    globalThis.fetch = async () => new Response(JSON.stringify({
      available: false,
      items: [],
      hasMore: false,
      complete: false
    }), { status: 200, headers: { 'content-type': 'application/json' } })
    assert.deepEqual(await searchPromptHistory(appUrl, 'needle'), {
      status: 'unavailable',
      items: [],
      hasMore: false,
      complete: false
    })

    globalThis.fetch = async () => new Response(JSON.stringify({ code: 'search-unavailable', message: 'off' }), {
      status: 503,
      headers: { 'content-type': 'application/json' }
    })
    assert.equal((await searchPromptHistory(appUrl, 'needle')).status, 'unavailable')

    globalThis.fetch = async () => new Response(JSON.stringify({ code: 'search-failed', message: 'boom' }), {
      status: 500,
      headers: { 'content-type': 'application/json' }
    })
    assert.equal((await searchPromptHistory(appUrl, 'needle')).status, 'error')

    globalThis.fetch = async () => {
      throw new TypeError('network down')
    }
    assert.equal((await searchPromptHistory(appUrl, 'needle')).status, 'error')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('search route maps an aborted request signal to 499', async () => {
  const service = {
    capabilities: () => ({ enabled: true, maxLimit: 100, indexedFields: ['prompt'] }),
    async search() {
      const error = new Error('aborted')
      error.code = 'SESSION_SEARCH_ABORTED'
      throw error
    }
  }
  const { searchRoute } = hostWithSearch({ sessionSearch: service })
  const controller = new AbortController()
  controller.abort()
  const response = await searchRoute.fetch(new Request(
    `http://localhost${PROMPT_HISTORY_SEARCH_ROUTE}?query=needle`,
    { signal: controller.signal }
  ))
  assert.equal(response.status, 499)
  assert.deepEqual(await response.json(), { code: 'aborted', message: 'request aborted' })
})

test('search route drops malformed provider items and clamps highlight spans', async () => {
  const service = {
    capabilities: () => ({ enabled: true, maxLimit: 100, indexedFields: ['prompt'] }),
    async search() {
      return {
        items: [
          null,
          { sessionId: 'missing-match' },
          { sessionId: 'empty-snippet', match: { field: 'prompt', snippet: '', highlights: [] } },
          {
            sessionId: 'clamped',
            title: 'T',
            match: {
              field: 'prompt',
              seq: null,
              time: Number.NaN,
              snippet: 'abcdef',
              highlights: [{ start: -4, end: 99 }, { start: 2, end: 2 }, { start: 'x', end: 3 }]
            }
          }
        ],
        hasMore: false,
        complete: true
      }
    }
  }
  const { searchRoute } = hostWithSearch({ sessionSearch: service })
  const response = await search(searchRoute, 'needle')
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), {
    available: true,
    items: [{
      sessionId: 'clamped',
      title: 'T',
      snippet: 'abcdef',
      highlights: [{ start: 0, end: 6 }]
    }],
    hasMore: false,
    complete: true
  })
})

test('searchPromptHistory rejects an aborted request and handles malformed payloads', async () => {
  const originalFetch = globalThis.fetch
  const appUrl = (relative) => new URL(relative, 'https://host.example/').href
  try {
    globalThis.fetch = (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
    })
    const controller = new AbortController()
    const pending = searchPromptHistory(appUrl, 'needle', controller.signal)
    controller.abort()
    await assert.rejects(pending, /aborted/)

    globalThis.fetch = async () => new Response('not-json', { status: 200 })
    assert.equal((await searchPromptHistory(appUrl, 'needle')).status, 'error')

    globalThis.fetch = async () => new Response(JSON.stringify({
      available: true,
      items: [
        null,
        { sessionId: '', snippet: 'bad' },
        { sessionId: 'good', snippet: 'needle', highlights: [{ start: 0, end: 6 }, { start: 'x', end: 1 }] }
      ],
      hasMore: false,
      complete: true
    }), { status: 200, headers: { 'content-type': 'application/json' } })
    assert.deepEqual(await searchPromptHistory(appUrl, 'needle'), {
      status: 'ready',
      items: [{ sessionId: 'good', snippet: 'needle', highlights: [{ start: 0, end: 6 }] }],
      hasMore: false,
      complete: true
    })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('search state hides results that belong to a previous query', () => {
  const ready = settledPromptHistorySearch('alpha', {
    status: 'ready',
    items: [{ sessionId: 's1', snippet: 'alpha prompt', highlights: [] }],
    hasMore: false,
    complete: true
  })
  assert.equal(visiblePromptHistorySearch(ready, 'alpha'), ready)
  assert.deepEqual(visiblePromptHistorySearch(ready, 'alphab'), {
    query: 'alphab',
    status: 'loading',
    items: [],
    hasMore: false,
    complete: false
  })
  assert.deepEqual(visiblePromptHistorySearch(ready, ''), idlePromptHistorySearch())
  assert.deepEqual(loadingPromptHistorySearch('beta'), {
    query: 'beta',
    status: 'loading',
    items: [],
    hasMore: false,
    complete: false
  })
  assert.deepEqual(failedPromptHistorySearch('gamma'), {
    query: 'gamma',
    status: 'error',
    items: [],
    hasMore: false,
    complete: false
  })
  assert.deepEqual(settledPromptHistorySearch('delta', {
    status: 'unavailable',
    items: [{ sessionId: 'ignored', snippet: 'ignored', highlights: [] }],
    hasMore: true,
    complete: true
  }), {
    query: 'delta',
    status: 'unavailable',
    items: [],
    hasMore: false,
    complete: false
  })
})

test('Host prompt search only runs for an open all-sessions request', () => {
  assert.equal(promptHistorySearchRequest(false, true, 'alpha'), null)
  assert.equal(promptHistorySearchRequest(true, false, 'alpha'), null)
  assert.equal(promptHistorySearchRequest(true, true, '   '), null)
  assert.equal(promptHistorySearchRequest(true, true, '  alpha  '), 'alpha')
})
