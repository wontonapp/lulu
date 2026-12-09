#!/usr/bin/env node
// Record cold and second opens at 390x844, 4G, CPU 4x.
//   node e2e/r47-video.mjs --api http://127.0.0.1:3323 --base http://127.0.0.1:3324 \
//     --user <name> --password-file <file> --out <dir>
import { mkdir, readFile, rename } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright'

const { values } = parseArgs({ options: {
  api: { type: 'string' },
  base: { type: 'string' },
  user: { type: 'string' },
  'password-file': { type: 'string' },
  out: { type: 'string' },
} })
for (const key of ['api', 'base', 'user', 'password-file', 'out']) if (!values[key]) throw new Error(`missing --${key}`)
for (const key of ['api', 'base']) {
  const url = new URL(values[key])
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error(`--${key} must be a local address`)
}
const password = (await readFile(values['password-file'], 'utf8')).trim()
const out = values.out
await mkdir(out, { recursive: true })
const login = await fetch(`${values.api}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: values.user, password }) })
if (!login.ok) throw new Error(`login ${login.status} ${await login.text()}`)
const pair = login.headers.getSetCookie()[0]?.split(';')[0]
if (!pair) throw new Error('login returned no cookie')
const [name, ...parts] = pair.split('=')
const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, recordVideo: { dir: out, size: { width: 390, height: 844 } } })
await context.addCookies([{ name, value: parts.join('='), domain: new URL(values.base).hostname, path: '/', httpOnly: true }])

async function throttle(page) {
  const cdp = await context.newCDPSession(page)
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: (9 * 1024 * 1024) / 8, uploadThroughput: (1.5 * 1024 * 1024) / 8, connectionType: 'cellular4g' })
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
}

const first = await context.newPage()
await throttle(first)
const t0 = Date.now()
await first.goto(`${values.base}/`, { waitUntil: 'commit' })
for (const at of [1_000, 2_000, 3_500]) {
  const wait = at - (Date.now() - t0)
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
  await first.screenshot({ path: `${out}/cold-${at}.png` })
}
await first.waitForSelector('section[data-round]', { timeout: 60_000 }).catch(() => null)
await new Promise((resolve) => setTimeout(resolve, 4_000))
await first.screenshot({ path: `${out}/cold-done.png` })
const cold = await first.video().path()
await first.close()
await rename(cold, `${out}/cold.webm`)

const second = await context.newPage()
await throttle(second)
const t1 = Date.now()
await second.goto(`${values.base}/`, { waitUntil: 'commit' })
for (const at of [800, 1_500]) {
  const wait = at - (Date.now() - t1)
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
  await second.screenshot({ path: `${out}/second-${at}.png` })
}
await second.waitForSelector('section[data-round]', { timeout: 60_000 }).catch(() => null)
await new Promise((resolve) => setTimeout(resolve, 3_000))
await second.screenshot({ path: `${out}/second-done.png` })
const warm = await second.video().path()
await second.close()
await rename(warm, `${out}/second.webm`)
await context.close()
await browser.close()
console.log('done')
