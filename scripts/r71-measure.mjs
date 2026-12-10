// R71 open-speed measurement. Production build through the real edge config,
// 390x844 device, 4x CPU slow-down, CDP network shaping applied to the page
// AND its service worker (Target auto-attach), so precache/SW passthrough
// traffic is shaped and counted instead of hiding as zero bytes.
//
//   node scripts/r71-measure.mjs --profile p1 --net 4g --scenario first --out first.json
//
// Every scenario writes one JSON: timestamped requests (bytes from
// Network.loadingFinished, dataReceived as a floor for still-open SSE), in-page
// marks (content/typing/spinner/shifts/long tasks), visibility transitions, and
// — with --edge-container — the gateway's own byte sum for cross-check.
import { chromium } from 'playwright'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

const BASE = process.env.R71_BASE ?? 'http://127.0.0.1:4020'
const SHOTS = process.env.R71_SHOTS ?? '/srv/wonton/tasks/demo-1202/r71-shots'
const PROFILES = process.env.R71_PROFILES ?? '/srv/wonton/tmp/r71/profiles'
const USER = process.env.R71_USER ?? 'ui-a'
const PASS = process.env.R71_PASS ?? 'ui-a-pass-1202'

function argv() {
  const out = {}
  const a = process.argv.slice(2)
  for (let i = 0; i < a.length; i += 2) out[a[i].replace(/^--/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = a[i + 1]
  return out
}
const opt = argv()
const scenario = opt.scenario
const network = opt.net ?? 'wifi'
const cpuRate = Number(opt.cpu ?? 4)
const desktop = opt.viewport === 'desktop'
const profile = path.join(PROFILES, opt.profile ?? 'p1')
const out = opt.out ?? `/srv/wonton/tmp/r71/${scenario}-${network}.json`
await mkdir(SHOTS, { recursive: true })
await mkdir(profile, { recursive: true })

// CDP throughput is bytes/s. Slow 4G: 1.6 Mbps down / 750 kbps up.
const NETCOND = {
  wifi: { offline: false, latency: 10, downloadThroughput: -1, uploadThroughput: -1 },
  '4g': { offline: false, latency: 150, downloadThroughput: 200_000, uploadThroughput: 93_750 },
  offline: { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 },
}[network]

const record = { scenario, network, cpuRate, startedAt: Date.now(), requests: [], marks: {}, console: [], errors: [], swTargets: 0 }
const started = performance.now() + performance.timeOrigin
const startedIso = new Date().toISOString()

function bytesByType() {
  const by = {}
  for (const r of record.requests) by[r.category] = (by[r.category] ?? 0) + r.bytes
  return by
}

const debugPort = 39000 + Math.floor(Math.random() * 900)
const context = await chromium.launchPersistentContext(profile, {
  headless: true,
  args: [`--remote-debugging-port=${debugPort}`],
  viewport: desktop ? { width: 1440, height: 900 } : { width: 390, height: 844 },
  deviceScaleFactor: desktop ? 1 : 2,
  isMobile: !desktop,
  hasTouch: !desktop,
  userAgent: desktop
    ? 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36'
    : 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Mobile Safari/537.36',
})
const browser = context.browser()
const reqs = new Map()

function classify(r, response) {
  const mime = response?.mimeType ?? ''
  const p = new URL(r.url).pathname
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('video/')) return 'video'
  if (r.type === 'EventSource' || mime.startsWith('text/event-stream')) return 'api-sse'
  if (p.startsWith('/api/mint/media/')) return 'image'
  if (p.startsWith('/api/')) return 'api'
  if (mime.includes('javascript') || /\.m?js$/.test(p)) return 'js'
  if (mime.startsWith('text/css') || p.endsWith('.css')) return 'css'
  if (mime.startsWith('font/') || /\.(woff2?|ttf|otf)$/.test(p)) return 'font'
  if (r.type === 'Script') return 'js'
  if (r.type === 'Stylesheet') return 'css'
  if (r.type === 'Font') return 'font'
  if (r.type === 'Image') return 'image'
  if (r.type === 'Media') return 'video'
  if (r.type === 'Document' || mime.startsWith('text/html')) return 'html'
  return 'other'
}

function handler(origin, sessionId) {
  return {
    request: (e) => reqs.set(`${sessionId ?? ''}:${e.requestId}`, {
      url: e.request.url, type: e.type, at: Date.now() - started, bytes: 0, origin,
    }),
    data: (e) => {
      const r = reqs.get(`${sessionId ?? ''}:${e.requestId}`)
      if (r) r.bytes = Math.max(r.bytes, r.bytes + e.encodedDataLength)
    },
    response: (e) => {
      const r = reqs.get(`${sessionId ?? ''}:${e.requestId}`)
      if (!r) return
      r.status = e.response.status
      r.fromSW = e.response.fromServiceWorker
      r.fromDisk = e.response.fromDiskCache
      r.mime = e.response.mimeType
      r.category = classify(r, e.response)
    },
    finished: (e) => {
      const key = `${sessionId ?? ''}:${e.requestId}`
      const r = reqs.get(key)
      if (!r) return
      r.bytes = Math.max(r.bytes, e.encodedDataLength || 0)
      r.doneAt = Date.now() - started
      record.requests.push(r)
      reqs.delete(key)
    },
    failed: (e) => {
      const key = `${sessionId ?? ''}:${e.requestId}`
      const r = reqs.get(key)
      if (!r) return
      r.doneAt = Date.now() - started
      r.failed = e.errorText
      record.requests.push(r)
      reqs.delete(key)
    },
  }
}

// Playwright's client CDP channel cannot address flattened child targets and
// its browser session is attached to the browser target (no Network domain).
// Open a second raw websocket to the browser's DevTools endpoint instead: the
// flattened protocol puts sessionId in the envelope, so SW fetches can be
// shaped and counted like page fetches.
const pending = new Map()
let ws = null
let wsId = 1

async function connectRaw() {
  let last = null
  for (let i = 0; i < 100; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${debugPort}/json/version`)
      const info = await res.json()
      ws = new WebSocket(info.webSocketDebuggerUrl)
      await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
      return
    } catch (e) { last = e; await new Promise((r) => setTimeout(r, 100)) }
  }
  throw new Error(`browser devtools endpoint never opened: ${last}`)
}

function sendTo(sessionId, method, params = {}) {
  const id = wsId++
  const key = `${sessionId ?? ''}:${id}`
  return new Promise((resolve, reject) => {
    pending.set(key, { resolve, reject })
    ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }))
  })
}

const swHandlers = new Map()
function swHandler(sessionId) {
  if (!swHandlers.has(sessionId)) swHandlers.set(sessionId, handler('sw', sessionId))
  return swHandlers.get(sessionId)
}

await connectRaw()
const attached = new Set()
ws.onmessage = (e) => {
  const msg = JSON.parse(e.data)
  if (msg.id) {
    const key = `${msg.sessionId ?? ''}:${msg.id}`
    const p = pending.get(key)
    if (!p) return
    pending.delete(key)
    if (msg.error) p.reject(new Error(msg.error.message))
    else p.resolve(msg.result)
    return
  }
  if (msg.method === 'Target.attachedToTarget') {
    const { sessionId, targetInfo } = msg.params
    if (targetInfo.type !== 'service_worker' || attached.has(sessionId)) return
    attached.add(sessionId)
    record.swTargets += 1
    sendTo(sessionId, 'Network.enable').catch((err) => record.errors.push(`sw-net: ${err.message}`))
    sendTo(sessionId, 'Network.emulateNetworkConditions', NETCOND).catch((err) => record.errors.push(`sw-shape: ${err.message}`))
    sendTo(sessionId, 'Emulation.setCPUThrottlingRate', { rate: cpuRate }).catch(() => {})
    sendTo(sessionId, 'Runtime.runIfWaitingForDebugger').catch(() => {})
    return
  }
  if (!msg.sessionId) return
  const h = swHandler(msg.sessionId)
  if (msg.method === 'Network.requestWillBeSent') h.request(msg.params)
  else if (msg.method === 'Network.dataReceived') h.data(msg.params)
  else if (msg.method === 'Network.responseReceived') h.response(msg.params)
  else if (msg.method === 'Network.loadingFinished') h.finished(msg.params)
  else if (msg.method === 'Network.loadingFailed') h.failed(msg.params)
}
await sendTo(null, 'Target.setAutoAttach', {
  autoAttach: true,
  waitForDebuggerOnStart: true,
  flatten: true,
  filter: [{ type: 'service_worker', exclude: false }],
})
const { targetInfos } = await sendTo(null, 'Target.getTargets')
for (const t of targetInfos.filter((x) => x.type === 'service_worker')) {
  await sendTo(null, 'Target.attachToTarget', { targetId: t.targetId, flatten: true }).catch(() => {})
}

async function prep(page) {
  const cdp = await context.newCDPSession(page)
  const h = handler('page')
  cdp.on('Network.requestWillBeSent', h.request)
  cdp.on('Network.dataReceived', h.data)
  cdp.on('Network.responseReceived', h.response)
  cdp.on('Network.loadingFinished', h.finished)
  cdp.on('Network.loadingFailed', h.failed)
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', NETCOND)
  await cdp.send('Performance.enable')
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuRate })
  await page.addInitScript(() => {
    const snap = (window.__r71 = { marks: [], shifts: 0, long: [], spinner: [], texts: [], visibility: [] })
    const t = () => performance.timeOrigin + performance.now()
    const visible = (el) => {
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth
    }
    const mark = (name, extra) => snap.marks.push({ name, at: t(), ...extra })
    mark('nav')
    const wanted = ['网页帮我发布出去，方便手机上打开。', '发布好了，点下面的卡片', '三家都看过了', '周末想带爸妈']
    const seen = new Set()
    const check = () => {
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        const s = wanted.find((x) => n.textContent.includes(x))
        if (s && !seen.has(s)) {
          const range = document.createRange()
          range.selectNodeContents(n)
          const rect = range.getBoundingClientRect()
          if (rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight) { seen.add(s); mark('message', { text: s }) }
        }
      }
      for (const el of document.querySelectorAll('img[src*="/api/"], video[src*="/api/"], img[src*="/api/mint/media"]')) {
        const ready = el.tagName !== 'VIDEO' || el.readyState >= 2
        if (ready && visible(el) && !el.__r71seen) { el.__r71seen = true; mark('pet-media', { src: el.currentSrc || el.src }) }
      }
      const typing = document.querySelector('textarea')
      if (typing && !typing.__r71seen && !typing.disabled && visible(typing)) { typing.__r71seen = true; mark('typing') }
      const boot = document.getElementById('boot')
      if (!window.__r71bootGone && (!boot || !visible(boot))) { window.__r71bootGone = true; mark('boot-hidden') }
      const spin = document.querySelector('#boot, .step-eyes-blink, .animate-spin, [data-slot="skeleton"]')
      const on = !!spin && visible(spin)
      const st = (window.__r71.spinOn ??= false)
      if (on !== st) { snap.spinner.push({ on, at: t() }); window.__r71.spinOn = on }
    }
    const loop = () => { check(); requestAnimationFrame(loop) }
    document.addEventListener('DOMContentLoaded', () => { mark('domcontentloaded'); requestAnimationFrame(loop) })
    new MutationObserver(() => {
      const boot = document.getElementById('boot')
      if (boot && !boot.__r71gone && !visible(boot)) { boot.__r71gone = true; mark('boot-hidden') }
    }).observe(document, { childList: true, subtree: true })
    window.addEventListener('load', () => mark('load'))
    window.__r71setVisibility = (state) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
    }
    document.addEventListener('visibilitychange', () => {
      snap.visibility.push({ state: document.visibilityState, at: t() })
      mark(`visibility:${document.visibilityState}`)
    })
    new PerformanceObserver((l) => { for (const e of l.getEntries()) { if (!e.hadRecentInput) snap.shifts += e.value } })
      .observe({ type: 'layout-shift', buffered: true })
    new PerformanceObserver((l) => { for (const e of l.getEntries()) snap.long.push({ at: e.startTime + performance.timeOrigin, ms: e.duration }) })
      .observe({ type: 'longtask', buffered: true })
    new PerformanceObserver((l) => { for (const e of l.getEntries()) mark(`paint:${e.name}`, { at: e.startTime + performance.timeOrigin }) })
      .observe({ type: 'paint', buffered: true })
    const toasts = new MutationObserver(() => {
      const text = document.body.innerText
      if (text.includes('有新版本') && !snap.texts.includes('有新版本')) { snap.texts.push('有新版本'); mark('toast-new-version') }
      if (text.includes('没连上') && !snap.texts.includes('没连上')) { snap.texts.push('没连上'); mark('offline-note') }
    })
    document.addEventListener('DOMContentLoaded', () => toasts.observe(document.body, { childList: true, subtree: true, characterData: true }))
  })
  page.on('console', (m) => { if (m.type() === 'error') record.console.push(m.text()) })
  page.on('pageerror', (e) => record.errors.push(String(e)))
}

async function login(page) {
  await page.waitForURL('**/login', { timeout: 30_000 }).catch(() => {})
  if (!page.url().includes('/login')) return false
  await page.fill('#username', USER)
  await page.fill('#password', PASS)
  await page.click('button[type=submit]')
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 90_000 })
  return true
}

async function openPage(navigate = '/') {
  if (opt.cookies) {
    const saved = JSON.parse(await readFile(opt.cookies, 'utf8'))
    await context.addCookies(saved)
  }
  const page = await context.newPage()
  await prep(page)
  await page.goto(BASE + navigate, { waitUntil: 'domcontentloaded', timeout: 120_000 })
  return page
}

async function waitSW(page) {
  await page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) return
    await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(r, 8000))])
  }).catch(() => {})
}

async function waitSettled(page) {
  await page.waitForTimeout(400)
  for (const sel of ['textarea', 'h1', 'h2', '[data-slot="skeleton"]']) {
    if (await page.locator(sel).first().isVisible().catch(() => false)) break
  }
}

async function step(page, name, action, settleSelector) {
  const before = Date.now() - started
  const from = page.url()
  const t0 = Date.now()
  await action()
  await page.waitForURL((u) => u.href !== from, { timeout: 8000 }).catch(() => {})
  let settled = null
  try {
    await page.locator(settleSelector).first().waitFor({ state: 'visible', timeout: 5000 })
    settled = Date.now() - t0
  } catch {}
  await waitSettled(page)
  record.marks[name] = {
    at: t0 - started,
    after: Date.now() - started,
    settledMs: settled,
    requests: record.requests.filter((r) => r.at >= before - 50).length,
    bytes: record.requests.filter((r) => r.at >= before - 50).reduce((s, r) => s + r.bytes, 0),
  }
}

async function edgeBytes() {
  if (!opt.edgeContainer) return null
  try {
    const log = execFileSync('docker', ['logs', '--since', startedIso, '--until', new Date().toISOString(), opt.edgeContainer], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    const sums = { assets: 0, media: 0, api: 0 }
    for (const line of log.split('\n')) {
      const m = line.match(/"GET (\S+) .*" (\d{3}) (\d+) /)
      if (!m) continue
      if (m[1].startsWith('/assets/')) sums.assets += Number(m[3])
      else if (m[1].startsWith('/api/mint/media/')) sums.media += Number(m[3])
      else if (m[1].startsWith('/api/')) sums.api += Number(m[3])
    }
    return sums
  } catch (e) {
    return { error: String(e).slice(0, 200) }
  }
}

try {
  if (scenario === 'first') {
    const page = await openPage('/')
    await login(page)
    await page.waitForTimeout(4200)
    await waitSW(page)
    record.marks.loginRedirected = true
    record.url = page.url()
    record.body = (await page.locator('body').innerText()).slice(0, 400)
    await page.screenshot({ path: `${SHOTS}/first-${network}.png` })
    record.marks.page = await page.evaluate(() => window.__r71)
    record.final = { title: await page.title(), hash: await page.evaluate(() => document.querySelector('script[type=module]')?.src ?? null) }
  } else if (scenario === 'open' || scenario === 'deploy') {
    const page = await openPage('/')
    await page.waitForTimeout(4200)
    await waitSW(page)
    record.url = page.url()
    record.body = (await page.locator('body').innerText()).slice(0, 400)
    await page.screenshot({ path: `${SHOTS}/${scenario}-${network}.png` })
    record.marks.page = await page.evaluate(() => window.__r71)
    record.final = { title: await page.title(), hash: await page.evaluate(() => document.querySelector('script[type=module]')?.src ?? null) }
    if (scenario === 'deploy') {
      await page.waitForTimeout(4000)
      record.marks.page = await page.evaluate(() => window.__r71)
    }
  } else if (scenario === 'deploy-update') {
    const page = await openPage('/')
    await page.waitForTimeout(4200)
    record.marks.beforeUpdate = (await page.evaluate(() => document.querySelector('script[type=module]')?.src ?? null))
    await page.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); await r?.update() })
    // Silent N+1: the new worker waits; a reload is the next open and lets it activate.
    await page.waitForFunction(async () => {
      const registration = await navigator.serviceWorker.getRegistration()
      return registration?.waiting != null
    }, null, { timeout: 90_000 })
    record.marks.updated = Date.now() - started
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(4200)
    record.marks.page = await page.evaluate(() => window.__r71)
    record.final = { hash: await page.evaluate(() => document.querySelector('script[type=module]')?.src ?? null) }
    await page.screenshot({ path: `${SHOTS}/deploy-update.png` })
  } else if (scenario === 'offline') {
    const page = await openPage('/')
    await page.waitForTimeout(5000)
    record.url = page.url()
    record.body = (await page.locator('body').innerText()).slice(0, 500)
    await page.screenshot({ path: `${SHOTS}/offline.png` })
    record.marks.page = await page.evaluate(() => window.__r71)
  } else if (scenario === 'nav') {
    const page = await openPage('/')
    await page.waitForTimeout(4200)
    const tap = (sel) => page.locator(sel).first().click({ timeout: 12_000 })
    await step(page, 'messages', () => tap('a[href="/messages"]'), 'h1')
    await step(page, 'dm', () => tap('a[href^="/dm/"]'), 'textarea')
    await step(page, 'back-chat', () => page.goBack({ timeout: 12_000 }), 'textarea')
    await step(page, 'me', () => tap('a[href="/me"]'), 'a[href="/pages"]')
    await step(page, 'pages', () => tap('a[href="/pages"]'), 'a[href^="/pages/"]')
    await step(page, 'page-first', () => tap('a[href^="/pages/"]'), 'h1')
    await step(page, 'pages-back', () => page.goBack({ timeout: 12_000 }), 'a[href^="/pages/"]')
    await step(page, 'me-again', () => tap('a[href="/me"]'), 'a[href="/pages"]')
    await step(page, 'chat-before-sides', () => tap('a[href="/"]'), 'textarea')
    await step(page, 'sides', async () => {
      await tap('header img')
      await tap('a[href="/sides"]')
    }, 'a[href^="/side/"]')
    await step(page, 'side-first', () => tap('a[href^="/side/"]'), 'textarea')
    await step(page, 'side-back', () => page.goBack({ timeout: 12_000 }), 'textarea')
    await page.screenshot({ path: `${SHOTS}/nav-end.png` })
    record.marks.page = await page.evaluate(() => window.__r71)
  } else if (scenario === 'background') {
    const page = await openPage('/')
    await page.waitForTimeout(3500)
    const bgCdp = await context.newCDPSession(page)
    await bgCdp.send('Page.enable')
    await page.evaluate(() => window.__r71setVisibility('hidden'))
    await bgCdp.send('Page.setWebLifecycleState', { state: 'frozen' })
    record.marks.backgroundStart = Date.now() - started
    await page.waitForTimeout(Number(opt.minutes ?? 10) * 60_000)
    const returned = Date.now() - started
    record.marks.returned = returned
    await bgCdp.send('Page.setWebLifecycleState', { state: 'active' })
    await page.evaluate(() => window.__r71setVisibility('visible'))
    await page.waitForFunction(() => document.visibilityState === 'visible', null, { timeout: 10_000 })
    await page.waitForTimeout(4000)
    record.marks.page = await page.evaluate(() => window.__r71)
    record.marks.requestsAfterReturn = record.requests.filter((r) => r.at > returned).length
    record.marks.bytesAfterReturn = record.requests.filter((r) => r.at > returned).reduce((s, r) => s + r.bytes, 0)
    await page.screenshot({ path: `${SHOTS}/background-return.png` })
  } else {
    throw new Error(`unknown scenario ${scenario}`)
  }
} catch (e) {
  record.fatal = String(e)
}
record.opt = opt
if (opt.saveCookies) await writeFile(opt.saveCookies, JSON.stringify(await context.cookies()))
record.endedAt = Date.now()
for (const [key, r] of reqs) { r.doneAt = Date.now() - started; record.requests.push(r); reqs.delete(key) }
record.bytesByType = bytesByType()
record.totalBytes = record.requests.reduce((s, r) => s + r.bytes, 0)
record.swServed = record.requests.filter((r) => r.fromSW).length
record.cacheHits = record.requests.filter((r) => r.fromDisk).length
record.swBytes = record.requests.filter((r) => r.origin === 'sw').reduce((s, r) => s + r.bytes, 0)
record.edgeBytes = await edgeBytes()
await writeFile(out, JSON.stringify(record, null, 1))
console.log(JSON.stringify({ out, scenario, network, totalBytes: record.totalBytes, swBytes: record.swBytes, byType: record.bytesByType, edgeBytes: record.edgeBytes, fatal: record.fatal }, null, 1))
await context.close()
