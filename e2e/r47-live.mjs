#!/usr/bin/env node
// Open a running side task through the preview server and observe live output.
//   node e2e/r47-live.mjs --api http://127.0.0.1:3323 --base http://127.0.0.1:3324 \
//     --user <name> --password-file <file> --side <taskId> [--out /tmp/live.png]
import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright'

const { values } = parseArgs({ options: {
  api: { type: 'string' },
  base: { type: 'string' },
  user: { type: 'string' },
  'password-file': { type: 'string' },
  side: { type: 'string' },
  out: { type: 'string' },
} })
for (const key of ['api', 'base', 'user', 'password-file', 'side']) if (!values[key]) throw new Error(`missing --${key}`)
for (const key of ['api', 'base']) {
  const url = new URL(values[key])
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error(`--${key} must be a local address`)
}
const password = (await readFile(values['password-file'], 'utf8')).trim()
const login = await fetch(`${values.api}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: values.user, password }) })
if (!login.ok) throw new Error(`login ${login.status} ${await login.text()}`)
const pair = login.headers.getSetCookie()[0]?.split(';')[0]
if (!pair) throw new Error('login returned no cookie')
const [name, ...parts] = pair.split('=')
const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
await context.addCookies([{ name, value: parts.join('='), domain: new URL(values.base).hostname, path: '/', httpOnly: true }])
const page = await context.newPage()
const sse = []
page.on('request', (req) => { if (req.url().includes('/events?')) sse.push(req.url()) })
await page.goto(`${values.base}/side/${values.side}`, { waitUntil: 'load' })
await page.waitForSelector('textarea', { timeout: 60_000 })
const before = await page.evaluate(() => ({ text: document.body.innerText.length }))
console.log('loaded', JSON.stringify(before))
const posted = await fetch(`${values.api}/api/tasks/${values.side}/messages`, { method: 'POST', headers: { cookie: pair, 'content-type': 'application/json' }, body: JSON.stringify({ text: '回一句话，说说现在在做什么' }) })
if (!posted.ok) throw new Error(`post ${posted.status} ${await posted.text()}`)
console.log('post', posted.status)
const started = Date.now()
while (Date.now() - started < 90_000) {
  const snap = await page.evaluate(() => ({
    text: document.body.innerText.length,
    last: document.body.innerText.slice(-120),
    thinking: document.querySelectorAll('[data-thinking-indicator], [role="status"][aria-label="在想"]').length,
  }))
  if (snap.last.includes('回一句话')) console.log('user-seen', JSON.stringify(snap))
  if (snap.text > before.text + 50) { console.log('reply', JSON.stringify(snap)); break }
  await new Promise((resolve) => setTimeout(resolve, 2_000))
}
console.log('sse', JSON.stringify(sse))
await page.screenshot({ path: values.out ?? '/tmp/r47-live-side.png' })
await browser.close()
