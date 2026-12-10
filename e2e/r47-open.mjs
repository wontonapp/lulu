#!/usr/bin/env node
// R47 cold/warm open timing for one conversation. 390x844, CPU 4x, 4G.
//   node r47-open.mjs --base http://127.0.0.1:3324 --api http://127.0.0.1:3323 \
//     --task <id> --user <name> --password-file <file> --label before [--runs 3]
// Each run does a cold open and then a reload (warm shell). Prints one JSON
// line per phase with request counts, bytes, first-screen and alignment time.
import { appendFile, readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { parseArgs } from 'node:util'

const { values: args, positionals } = parseArgs({ allowPositionals: true, options: {
  base: { type: 'string' },
  api: { type: 'string' },
  task: { type: 'string' },
  user: { type: 'string' },
  'password-file': { type: 'string' },
  label: { type: 'string' },
  runs: { type: 'string' },
  out: { type: 'string' },
  'skip-cold': { type: 'boolean' },
  'block-api': { type: 'boolean' },
} })
if (positionals.length) throw new Error(`unexpected argument ${positionals[0]}`)
const base = args.base
const apiBase = args.api
const taskId = args.task
const user = args.user
const passwordFile = args['password-file']
const label = args.label ?? 'run'
const runs = Number(args.runs ?? 3)
const skipCold = args['skip-cold'] ?? false
const blockApi = args['block-api'] ?? false
const outFile = args.out
if (!base || !apiBase || !taskId || !user || !passwordFile) throw new Error('missing args')
for (const [key, value] of [['--base', base], ['--api', apiBase]]) {
  const url = new URL(value)
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error(`${key} must be a local address`)
}
const password = (await readFile(passwordFile, 'utf8')).trim()
const login = await fetch(`${apiBase}/api/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: user, password }),
})
if (!login.ok) throw new Error(`login ${login.status} ${await login.text()}`)
const pair = login.headers.getSetCookie()[0]?.split(';')[0]
if (!pair) throw new Error('login returned no cookie')
const [cookieName, ...rest] = pair.split('=')
const cookieValue = rest.join('=')
const cookieDomain = new URL(base).hostname

const browser = await chromium.launch()

// Warm run without DOM polling: wait for the last round text, then a short
// settle. Polling evaluates can hang a wedged renderer; waitForFunction has a
// timeout of its own.
async function openOnce(context, page, run) {
  const cdp = await within(context.newCDPSession(page), 15_000, null)
  if (cdp) {
    await within(cdp.send('Network.enable'), 5_000, null)
    await within(cdp.send('Network.setCacheDisabled', { cacheDisabled: false }), 5_000, null)
    await within(cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: (9 * 1024 * 1024) / 8, uploadThroughput: (1.5 * 1024 * 1024) / 8, connectionType: 'cellular4g' }), 5_000, null)
    await within(cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 }), 5_000, null)
  }
  const stats = { cdp: Boolean(cdp), totalReqs: 0, taskReqs: 0, taskBytes: 0, sseOpened: false, errors: [] }
  page.on('pageerror', (error) => stats.errors.push(String(error).slice(0, 120)))
  const urls = new Map()
  cdp?.on('Network.requestWillBeSent', (event) => {
    urls.set(event.requestId, event.request.url)
    stats.totalReqs += 1
    if (event.request.url.includes('/api/tasks/')) stats.taskReqs += 1
    if (event.request.url.includes(`/api/tasks/${taskId}/events?`)) stats.sseOpened = true
  })
  cdp?.on('Network.loadingFinished', (event) => {
    if ((urls.get(event.requestId) ?? '').includes('/api/tasks/')) stats.taskBytes += event.encodedDataLength
  })
  if (blockApi) await page.route('**/api/tasks/**', () => undefined)
  const started = Date.now()
  await within(page.goto(`${base}/index.html`, { waitUntil: 'commit', timeout: 120_000 }), 130_000, null)
  await within(page.waitForFunction(() => {
    const last = [...document.querySelectorAll('section[data-round]')].at(-1)
    return Boolean(last && (last.textContent ?? '').length > 20)
  }, undefined, { timeout: 90_000, polling: 250 }), 95_000, null)
  const firstScreen = Date.now() - started
  await new Promise((resolve) => setTimeout(resolve, 2_500))
  const dom = await within(page.evaluate(() => ({ href: location.href, ready: document.readyState, rounds: document.querySelectorAll('section[data-round]').length, text: (document.body.textContent ?? '').slice(-120) })), 10_000, { href: '-', ready: '-', rounds: -1, text: '' })
  const row = { label, phase: 'warm', run, firstScreen, aligned: firstScreen + 2_500, ...stats, ...dom }
  out.push(row)
  console.log(JSON.stringify(row))
  if (outFile) await appendFile(outFile, `${JSON.stringify(row)}\n`)
}
const within = (promise, ms, fallback) => Promise.race([
  promise.catch(() => fallback),
  new Promise((resolve) => setTimeout(() => resolve(fallback), ms)),
])
const out = []

async function open(context, page, phase, run) {
  const cdp = await within(context.newCDPSession(page), 15_000, null)
  if (cdp) {
    await within(cdp.send('Network.enable'), 5_000, null)
    await within(cdp.send('Network.setCacheDisabled', { cacheDisabled: false }), 5_000, null)
    await within(cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 40,
      downloadThroughput: (9 * 1024 * 1024) / 8,
      uploadThroughput: (1.5 * 1024 * 1024) / 8,
      connectionType: 'cellular4g',
    }), 5_000, null)
    await within(cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 }), 5_000, null)
  }
  const onCdp = (name, listener) => cdp?.on(name, listener)

  const stats = { taskReqs: 0, taskBytes: 0, historyReqs: 0, historyBytes: 0, sseOpened: false, sseBytes: 0, taskPaths: [] }
  const urls = new Map()
  onCdp('Network.requestWillBeSent', (event) => {
    const url = event.request.url
    urls.set(event.requestId, url)
    if (!url.startsWith(base)) return
    const path = url.slice(base.length)
    if (path.startsWith(`/api/tasks/${taskId}`)) {
      stats.taskReqs += 1
      stats.taskPaths.push(path.split('?')[0] ?? path)
      if (path.startsWith(`/api/tasks/${taskId}/history`)) stats.historyReqs += 1
    }
    if (path.startsWith(`/api/tasks/${taskId}/events?`)) stats.sseOpened = true
  })
  onCdp('Network.loadingFinished', (event) => {
    const url = urls.get(event.requestId) ?? ''
    if (!url.startsWith(base)) return
    const path = url.slice(base.length)
    if (path.startsWith(`/api/tasks/${taskId}`)) stats.taskBytes += event.encodedDataLength
    if (path.startsWith(`/api/tasks/${taskId}/history`)) stats.historyBytes += event.encodedDataLength
    if (path.startsWith(`/api/tasks/${taskId}/events?`)) stats.sseBytes += event.encodedDataLength
  })

  await within(page.goto(`${base}/`, { waitUntil: 'commit', timeout: 120_000 }), 130_000, null)
  const started = await within(page.evaluate(() => performance.now()), 10_000, 0)
  let firstScreen = null
  let firstScreenRound = null
  let aligned = null
  let thinks = 0
  let worstThinkTop = null
  const deadline = Date.now() + 150_000
  let quietSince = null
  while (Date.now() < deadline) {
    const snap = await within(page.evaluate(() => {
      const rounds = [...document.querySelectorAll('section[data-round]')]
      const last = rounds.at(-1)
      const rect = last?.getBoundingClientRect()
      const shown = !!rect && rect.top < window.innerHeight && rect.top > -50 && (last?.textContent ?? '').length > 8
      const thinking = [...document.querySelectorAll('[data-thinking-indicator], [role="status"][aria-label="在想"]')]
      const top = thinking[0]?.closest('section[data-round]')
      return {
        at: performance.now(),
        rounds: rounds.length,
        shown,
        shownIndex: shown ? rounds.length - 1 : null,
        thinking: thinking.length,
        thinkingIndex: top ? rounds.indexOf(top) : null,
      }
    }), 10_000, null)
    if (snap) {
      if (snap.thinking > 0) {
        thinks += 1
        if (worstThinkTop === null || (snap.thinkingIndex !== null && snap.thinkingIndex < worstThinkTop)) worstThinkTop = snap.thinkingIndex
      }
      if (firstScreen === null && snap.shown) {
        firstScreen = snap.at - started
        firstScreenRound = snap.shownIndex
      }
      const calm = stats.sseOpened && snap.thinking === 0
      if (calm) {
        quietSince ??= snap.at
        if (snap.at - quietSince > 1_200) {
          aligned = snap.at - started
          break
        }
      } else quietSince = null
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  if (aligned === null) aligned = -1
  const row = { label, phase, run, firstScreen, firstScreenRound, aligned, thinkSamples: thinks, worstThinkTop, ...stats }
  out.push(row)
  console.log(JSON.stringify(row))
  if (outFile) await appendFile(outFile, `${JSON.stringify(row)}\n`)
  await within(cdp?.detach() ?? Promise.resolve(), 5_000, null)
}

// First touch after a deploy pays Vite's transform work; keep it out of the data.
if (!skipCold) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  await context.addCookies([{ name: cookieName, value: cookieValue, domain: cookieDomain, path: '/', httpOnly: true, sameSite: 'Lax' }])
  const page = await context.newPage()
  await within(page.goto(`${base}/`, { waitUntil: 'load', timeout: 240_000 }), 250_000, null)
  await page.waitForSelector('section[data-round]', { timeout: 240_000 }).catch(() => null)
  await within(context.close(), 20_000, null)
}

for (let run = 1; run <= runs; run++) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    // The dev-mode SW mis-serves navigations on this Vite; the query cache
    // under test lives in IndexedDB, not the SW.
    serviceWorkers: skipCold ? 'block' : 'allow',
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  })
  await context.addCookies([{ name: cookieName, value: cookieValue, domain: cookieDomain, path: '/', httpOnly: true, sameSite: 'Lax' }])
  const page = await context.newPage()
  try {
    if (skipCold) {
      // An unmeasured load in the same context makes SW and IndexedDB warm.
      await within(page.goto(`${base}/`, { waitUntil: 'commit', timeout: 120_000 }), 130_000, null)
      await page.waitForSelector('section[data-round]', { timeout: 90_000 }).catch(() => null)
      // The persister throttles writes; give IndexedDB a beat to land the cache.
      await new Promise((resolve) => setTimeout(resolve, 4_000))
      const second = await context.newPage()
      await openOnce(context, second, run)
      await within(second.close(), 15_000, null)
      await page.close().catch(() => undefined)
      continue
    }
    await open(context, page, 'cold', run)
    await page.evaluate(() => navigator.serviceWorker?.ready.then(() => true)).catch(() => null)
    await page.close().catch(() => undefined)
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    const warmPage = await context.newPage()
    await within(open(context, warmPage, 'warm', run), 210_000, null)
    await within(warmPage.close(), 15_000, null)
  } finally {
    await within(context.close(), 20_000, null)
  }
}

await browser.close()
const med = (phase, key) => {
  const values = out.filter((row) => row.phase === phase).map((row) => row[key]).filter((v) => typeof v === 'number' && v >= 0).sort((a, b) => a - b)
  return values.length ? values[Math.floor(values.length / 2)] : null
}
const summary = { label, median: {} }
for (const key of ['firstScreen', 'firstScreenRound', 'aligned', 'thinkSamples', 'worstThinkTop', 'taskReqs', 'taskBytes', 'historyReqs', 'historyBytes', 'sseBytes']) {
  for (const phase of ['cold', 'warm']) summary.median[`${phase}.${key}`] = med(phase, key)
}
console.log(JSON.stringify(summary))
if (outFile) await appendFile(outFile, `${JSON.stringify(summary)}\n`)
