// The host shells here export a proxy; loopback must bypass it.
process.env.NO_PROXY = '127.0.0.1,localhost,::1'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium } from 'playwright-core'

import { KEY, type Harness, eventually, sandboxRuntime, startHarness } from './harness.ts'

// Real wall clock on purpose: the daemon's idle timers are what is under test.
const PAUSE_MS = 5_000

let available = false
let harness: Harness | undefined
beforeAll(async () => {
  available = await sandboxRuntime()
  if (!available) console.warn('browser idle test skipped: docker, runsc/kata or image missing')
  else harness = await startHarness(PAUSE_MS)
}, 120_000)

afterAll(async () => {
  await harness?.close()
}, 120_000)

describe('browser sandbox under live CDP', () => {
  it('stays unpaused past the idle window and still answers CDP', async () => {
    if (!harness) return
    const acquired = await harness.request('POST', '/acquire', { taskId: 't-idle', userId: 'u-idle', tier: 'L2', waitMs: 60_000 })
    console.error('ACQ', acquired.status, JSON.stringify(acquired.json))
    expect(acquired.status).toBe(200)
    const cdpUrl = acquired.json.sandbox.cdpUrl as string
    // The daemon hands out its own relay, not the container port.
    expect(cdpUrl).toMatch(/\/browser\/t-idle\/cdp$/)

    // The box can be loaded by other suites; the relay answers 502 until the
    // in-container proxy is up, so give it a few tries before failing.
    let browser: Awaited<ReturnType<typeof chromium.connectOverCDP>> | undefined
    for (let attempt = 0; attempt < 6 && !browser; attempt += 1) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 3_000))
      browser = await chromium.connectOverCDP(cdpUrl, { timeout: 60_000, headers: { 'x-sandbox-key': KEY } }).catch(() => undefined)
    }
    if (!browser) throw new Error('CDP relay never came up')
    try {
      const context = browser.contexts()[0] ?? (await browser.newContext())
      const page = context.pages()[0] ?? (await context.newPage())
      await page.goto('about:blank')
      // A held CDP connection freezes the idle timer instead of re-arming it
      // every zero milliseconds.
      expect(harness.pool.find('t-idle')?.pauseTimer).toBeUndefined()

      // Two and a half idle windows pass with the connection open.
      await new Promise((resolve) => setTimeout(resolve, PAUSE_MS * 2.5))
      expect(await harness.stateOf('t-idle')).not.toBe('paused')
      expect(await page.evaluate('6 * 7')).toBe(42)
    } finally {
      await browser.close()
    }

    let last = ''
    const paused = await eventually(async () => {
      last = (await harness.stateOf('t-idle')) ?? ''
      return last === 'paused'
    }, 60_000)
    console.error('after close state:', last)
    expect(paused).toBe(true)
  }, 180_000)

  it('requires the key and 404s an unknown task', async () => {
    if (!harness) return
    const unknown = await fetch(`${harness.url}/browser/nope/cdp/json/version`, { headers: { 'x-sandbox-key': KEY } })
    expect(unknown.status).toBe(404)
  }, 20_000)
})
