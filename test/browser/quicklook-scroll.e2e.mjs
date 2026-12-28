/**
 * Standalone headless-Chrome contract for Quick Look scrolling.
 *
 * Opens the real Quick Look controller in a minimal page, hovers a long code
 * file with a real pointer, scrolls the code view, then verifies that an
 * outside scroll cannot dismiss the card while the pointer is inside it, and
 * that leaving the card plus scrolling outside still dismisses it.
 *
 * Run: node test/browser/quicklook-scroll.e2e.mjs
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const sourceRoot = process.env.QUICKLOOK_SOURCE_ROOT === undefined
  ? root
  : resolve(process.env.QUICKLOOK_SOURCE_ROOT)
const chromePath = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
if (!existsSync(chromePath)) {
  console.log(`quicklook-scroll: skipped (no Chrome at ${chromePath}; set CHROME_BIN to run it)`)
  process.exit(0)
}

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms))

/** Build the real Quick Look controller as one classic browser script. */
async function buildQuickLook() {
  const entry = `import { installQuickLook } from ${JSON.stringify(resolve(sourceRoot, 'src/browser/hover-quick-look/install.ts'))};
window.installQuickLook = installQuickLook;`
  const result = await build({
    stdin: { contents: entry, resolveDir: sourceRoot, loader: 'ts' },
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    logLevel: 'silent'
  })
  return result.outputFiles[0].text
}

/** Launch headless Chrome and return its DevTools endpoint. */
async function launchChrome(url) {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-quicklook-e2e-'))
  const proc = spawn(chromePath, [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--disable-extensions',
    '--mute-audio',
    '--no-proxy-server',
    '--window-size=1200,800',
    url
  ], { stdio: ['ignore', 'ignore', 'ignore'] })
  const portFile = join(profileDir, 'DevToolsActivePort')
  const deadline = Date.now() + 20000
  let port = 0
  while (Date.now() < deadline) {
    try {
      port = Number((await readFile(portFile, 'utf8')).split('\n')[0])
      if (port > 0) break
    } catch {
      // not written yet
    }
    await sleep(100)
  }
  if (port === 0) {
    proc.kill('SIGKILL')
    await rm(profileDir, { recursive: true, force: true })
    throw new Error('Chrome did not expose a CDP port')
  }
  let target = null
  for (let attempt = 0; attempt < 50 && target === null; attempt += 1) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      target = targets.find((entry) => entry.type === 'page' && entry.webSocketDebuggerUrl) ?? null
    } catch {
      // DevTools listener may not be ready yet
    }
    if (target === null) await sleep(100)
  }
  if (target === null) {
    proc.kill('SIGKILL')
    await rm(profileDir, { recursive: true, force: true })
    throw new Error('Chrome did not expose a page target')
  }
  return {
    wsUrl: target.webSocketDebuggerUrl,
    async close() {
      proc.kill('SIGTERM')
      await sleep(400)
      proc.kill('SIGKILL')
      await rm(profileDir, { recursive: true, force: true })
    }
  }
}

/** Minimal CDP client over Node's global WebSocket. */
async function connect(wsUrl) {
  const socket = new WebSocket(wsUrl)
  await new Promise((resolveOpen, rejectOpen) => {
    socket.onopen = resolveOpen
    socket.onerror = () => rejectOpen(new Error('CDP connect failed'))
  })
  let nextId = 1
  const pending = new Map()
  socket.onmessage = (event) => {
    const message = JSON.parse(String(event.data))
    if (message.id === undefined) return
    const waiter = pending.get(message.id)
    if (waiter === undefined) return
    pending.delete(message.id)
    if (message.error) waiter.reject(new Error(message.error.message || 'CDP error'))
    else waiter.resolve(message.result ?? {})
  }
  return {
    send(method, params = {}) {
      const id = nextId++
      return new Promise((resolveSend, rejectSend) => {
        pending.set(id, { resolve: resolveSend, reject: rejectSend })
        socket.send(JSON.stringify({ id, method, params }))
      })
    },
    close() {
      socket.close()
    }
  }
}

const bundle = await buildQuickLook()
const temp = await mkdtemp(join(tmpdir(), 'dsh-quicklook-page-'))
const pagePath = join(temp, 'index.html')
const html = `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;background:#fff;font:14px/20px sans-serif}
#outside{position:absolute;top:0;left:0;width:160px;height:120px;overflow:auto;background:#eee}
#outside div{height:1400px}
[data-files-navigator]{position:absolute;top:180px;left:40px;width:280px;margin:0;padding:0;list-style:none}
[data-files-navigator] li{height:40px;line-height:40px;cursor:pointer}
</style></head><body>
<div id="outside"><div>outside scroller</div></div>
<ul data-files-navigator><li id="file-row" data-files-entry="file" data-files-path="src/fake.ts">fake.ts</li></ul>
<script>${bundle}</script>
<script>
(function(){
  const lines = Array.from({ length: 220 }, (_, i) => 'const value' + i + ' = ' + i + '; // code preview line').join('\\n');
  window.fetch = async function(url) {
    const text = String(url);
    if (text.includes('preview')) {
      return new Response(JSON.stringify({ mime: 'text/typescript', size: lines.length, previewable: true, kind: 'text', text: lines }), {
        status: 200, headers: { 'content-type': 'application/json' }
      });
    }
    return new Response('missing', { status: 404 });
  };
  const effect = (setup) => { const dispose = setup(); return typeof dispose === 'function' ? dispose : () => {}; };
  try {
    installQuickLook({ effect }, {
      t: (key) => key,
      appUrl: (relative) => new URL(relative, location.href).href,
      rawRoute: '/raw',
      previewRoute: '/preview',
      attachmentUrl: () => '',
      formatBytes: () => '',
      icons: { file: '', open: '', download: '' }
    });
  } catch (error) {
    window.__installError = String(error && error.stack || error);
  }
})();
</script></body></html>`
await writeFile(pagePath, html)
const chrome = await launchChrome(pathToFileURL(pagePath).href)
let cdp = null
let passed = 0
const check = (value, message) => {
  assert.ok(value, message)
  passed += 1
  console.log(`  ok  ${message}`)
}
try {
  cdp = await connect(chrome.wsUrl)
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false })
  const evaluate = async (expression) => {
    const result = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || 'evaluation failed')
    return result.result?.value
  }
  const waitFor = async (expression, label) => {
    const deadline = Date.now() + 10000
    while (Date.now() < deadline) {
      if (await evaluate(`Boolean(${expression})`)) return
      await sleep(50)
    }
    throw new Error(`timed out waiting for ${label}`)
  }
  const mouse = async (x, y) => {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  }
  // Let the emulated viewport's async window resize reach the page before
  // hovering; the Quick Look resize listener closes an opening card.
  await waitFor('window.innerWidth === 1200 && window.innerHeight === 800', 'viewport applied')
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
  await waitFor('document.readyState === "complete" && !!document.querySelector("#file-row")', 'page ready')
  const installError = await evaluate('window.__installError || null')
  if (installError !== null) throw new Error(`Quick Look install failed: ${installError}`)
  const row = await evaluate('(() => { const r = document.querySelector("#file-row").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()')
  await mouse(row.x, row.y)
  await waitFor('!!document.querySelector(".dsa-quicklook .dsa-code")', 'code preview card')
  const code = await evaluate('(() => { const r = document.querySelector(".dsa-code").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, scrollHeight: document.querySelector(".dsa-code").scrollHeight, clientHeight: document.querySelector(".dsa-code").clientHeight }; })()')
  check(code.scrollHeight > code.clientHeight, 'code preview is a scroll view')
  await mouse(code.x, code.y)
  await sleep(120)
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: code.x, y: code.y, deltaX: 0, deltaY: 300 })
  await sleep(120)
  const inner = await evaluate('document.querySelector(".dsa-code").scrollTop')
  check(inner > 0, 'wheel scrolls the code preview')
  await mouse(code.x + 2, code.y + 2)
  await sleep(500)
  check(await evaluate('!!document.querySelector(".dsa-quicklook")'), 'a slight pointer move keeps the card open after inner scrolling')
  await evaluate('document.querySelector("#outside").scrollTop = 300')
  await sleep(80)
  check(await evaluate('!!document.querySelector(".dsa-quicklook")'), 'an outside scroll does not dismiss the card while the pointer is inside it')
  check(await evaluate('getComputedStyle(document.querySelector(".dsa-quicklook-layer")).overscrollBehaviorY') === 'contain', 'the preview layer contains overscroll')
  check(await evaluate('getComputedStyle(document.querySelector(".dsa-code")).overscrollBehaviorY') === 'contain', 'the code preview contains overscroll')
  check(await evaluate('(() => { const host = document.createElement("div"); host.className = "dsa-md"; const pre = document.createElement("pre"); host.appendChild(pre); document.body.appendChild(host); const value = getComputedStyle(pre).overscrollBehaviorY; host.remove(); return value; })()') === 'contain', 'markdown code blocks contain overscroll')
  await mouse(80, 60)
  await sleep(80)
  await evaluate('document.querySelector("#outside").scrollTop = 500')
  await sleep(80)
  check(await evaluate('!document.querySelector(".dsa-quicklook")'), 'an outside scroll with the pointer outside still dismisses the card')
  console.log(`quicklook-scroll e2e: ${passed} checks passed`)
} finally {
  if (cdp !== null) cdp.close()
  await chrome.close()
  await rm(temp, { recursive: true, force: true })
}
