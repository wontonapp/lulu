#!/usr/bin/env node
// Mobile cold/warm load measurements at 390x844 with CDP network + CPU throttling.
// Usage: node e2e/perf.mjs <label> [--base http://127.0.0.1:3020] [--runs 3]
// Writes e2e/shots/perf-<label>.json and .md. Uses test accounts only.
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { chromium } from 'playwright'

import { accounts, base as defaultBase, login } from './lib.mjs'

const label = process.argv[2] ?? 'run'
const flag = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1] : fallback
}
const base = flag('base', defaultBase)
const runs = Number(flag('runs', '3'))
const taskId = flag('task', '6097e531-a032-41de-9e0b-e2bed7b6e546')
const user = flag('user', 'a14-lin')
const outDir = path.join(import.meta.dirname, 'shots')
const profiles = {
  slow4g: { label: '慢 4G', down: (1.6 * 1024 * 1024) / 8, up: (750 * 1024) / 8, rtt: 150, cpu: 4 },
  '4g': { label: '正常 4G', down: (9 * 1024 * 1024) / 8, up: (1.5 * 1024 * 1024) / 8, rtt: 40, cpu: 1 },
}
const pages = ['login', 'home', 'task', 'files']

const all = await accounts()
const session = await login(all.pick(user))
const cookie = session.cookie.split('=')[0]
const cookieValue = session.cookie.slice(cookie.length + 1)

const browser = await chromium.launch()
const results = []

function nowMs() {
  return Number(process.hrtime.bigint() / 1_000_000n)
}

async function measure(profile, name, context) {
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: false })
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: profile.rtt,
    downloadThroughput: profile.down,
    uploadThroughput: profile.up,
    connectionType: 'cellular4g',
  })
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.cpu })

  const urls = new Map()
  const bytes = { Document: 0, Script: 0, Stylesheet: 0, Font: 0, Image: 0, XHR: 0, Fetch: 0, Other: 0 }
  const counts = { Document: 0, Script: 0, Stylesheet: 0, Font: 0, Image: 0, XHR: 0, Fetch: 0, Other: 0 }
  let cacheHits = 0
  const inflight = new Set()
  cdp.on('Network.requestWillBeSent', (event) => {
    const type = event.type ?? 'Other'
    urls.set(event.requestId, { url: event.request.url, type })
    const bucket = ['Document', 'Script', 'Stylesheet', 'Font', 'Image', 'XHR', 'Fetch'].includes(type) ? type : 'Other'
    counts[bucket] += 1
    if (!event.request.url.includes('/events')) inflight.add(event.requestId)
  })
  cdp.on('Network.loadingFinished', (event) => {
    const info = urls.get(event.requestId)
    if (info) {
      const bucket = ['Document', 'Script', 'Stylesheet', 'Font', 'Image', 'XHR', 'Fetch'].includes(info.type) ? info.type : 'Other'
      bytes[bucket] += event.encodedDataLength
    }
    inflight.delete(event.requestId)
  })
  cdp.on('Network.loadingFailed', (event) => { inflight.delete(event.requestId) })
  cdp.on('Network.requestServedFromCache', () => { cacheHits += 1 })

  await page.addInitScript(() => {
    window.__fcp = null
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) if (entry.name === 'first-contentful-paint') window.__fcp = entry.startTime
    }).observe({ type: 'paint', buffered: true })
  })

  const started = nowMs()
  await page.goto(base + pathFor(name), { waitUntil: 'commit', timeout: 120_000 })
  let clickable = null
  try {
    clickable = await waitClickable(page, name)
  } catch {
    clickable = null
  }
  const fcp = await page.evaluate(() => window.__fcp).catch(() => null)

  // Workbox install fetches in the background; give it a chance to finish so the
  // second load really is a warm load.
  await page.evaluate(() => navigator.serviceWorker?.ready.then(() => true)).catch(() => null)
  await settle(inflight, nowMs() + 30_000)

  const first = { fcp, clickable, bytes: { ...bytes }, counts: { ...counts }, cacheHits, wall: nowMs() - started }
  for (const key of Object.keys(bytes)) { bytes[key] = 0; counts[key] = 0 }

  const secondStarted = nowMs()
  await page.reload({ waitUntil: 'commit', timeout: 120_000 })
  let secondClickable = null
  try {
    secondClickable = await waitClickable(page, name)
  } catch {
    secondClickable = null
  }
  const secondFcp = await page.evaluate(() => window.__fcp).catch(() => null)
  await settle(inflight, nowMs() + 30_000)
  const second = { fcp: secondFcp, clickable: secondClickable, bytes: { ...bytes }, counts: { ...counts }, cacheHits, wall: nowMs() - secondStarted }
  await page.close()
  return { first, second }
}

function pathFor(name) {
  if (name === 'login') return '/login'
  if (name === 'home') return '/'
  return `/t/${taskId}`
}

async function waitClickable(page, name) {
  if (name === 'login') {
    await page.locator('#username').waitFor({ state: 'visible', timeout: 60_000 })
  } else if (name === 'files') {
    await page.getByPlaceholder(/说说你要做什么|接着做/).waitFor({ state: 'visible', timeout: 60_000 })
    await page.getByRole('button', { name: '电脑', exact: true }).click()
    await page.getByRole('tab', { name: '文件' }).click()
    await page.locator('li button:visible').first().waitFor({ state: 'visible', timeout: 60_000 })
  } else {
    await page.locator('textarea:visible').first().waitFor({ state: 'visible', timeout: 60_000 })
  }
  return page.evaluate(() => performance.now())
}

async function settle(inflight, deadline) {
  let quietSince = null
  while (nowMs() < deadline) {
    if (inflight.size === 0) {
      quietSince ??= nowMs()
      if (nowMs() - quietSince >= 800) return
    } else quietSince = null
    await new Promise((r) => setTimeout(r, 100))
  }
}

for (const [key, profile] of Object.entries(profiles)) {
  for (const name of pages) {
    for (let run = 0; run < runs; run++) {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      })
      if (name !== 'login') {
        await context.addCookies([{ name: cookie, value: cookieValue, domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Lax' }])
      }
      try {
        const value = await measure(profile, name, context)
        const record = { profile: key, page: name, run, ...value }
        results.push(record)
        console.log(`${key} ${name} #${run + 1}: fcp=${Math.round(value.first.fcp ?? -1)} click=${Math.round(value.first.clickable ?? -1)} kB=${Math.round((value.first.bytes.Script + value.first.bytes.Stylesheet) / 1024)} warmClick=${Math.round(value.second.clickable ?? -1)} warmBytes=${value.second.cacheHits}`)
      } catch (error) {
        results.push({ profile: key, page: name, run, error: String(error) })
        console.error(`${key} ${name} #${run + 1}: ${error}`)
      } finally {
        await context.close()
      }
    }
  }
}

await browser.close()
await mkdir(outDir, { recursive: true })
await writeFile(path.join(outDir, `perf-${label}.json`), JSON.stringify({ label, base, taskId, results }, null, 2))

const median = (values) => {
  const list = values.filter((v) => typeof v === 'number' && v >= 0).sort((a, b) => a - b)
  return list.length ? list[Math.floor(list.length / 2)] : null
}
const col = (rows, phase, field) => rows.map((r) => r[phase]?.[field])
const total = (r, phase) => Object.values(r[phase]?.bytes ?? {}).reduce((a, b) => a + b, 0)
const md = ['| 档位 | 页面 | 首内容 ms | 能点 ms | 总 KB | JS KB | CSS KB | 字体 KB | 图片 KB | 请求 | 二次打开 KB | 二次能点 ms | 缓存命中 |', '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|']
for (const [key, profile] of Object.entries(profiles)) {
  for (const name of pages) {
    const rows = results.filter((r) => r.profile === key && r.page === name && !r.error)
    if (!rows.length) continue
    const kb = (v) => (v === null ? '—' : (v / 1024).toFixed(1))
    md.push(`| ${profile.label} | ${name} | ${median(col(rows, 'first', 'fcp'))?.toFixed(0) ?? '—'} | ${median(col(rows, 'first', 'clickable'))?.toFixed(0) ?? '—'} | ${kb(median(rows.map((r) => total(r, 'first'))))} | ${kb(median(col(rows, 'first', 'bytes')?.map((b) => b.Script)))} | ${kb(median(col(rows, 'first', 'bytes')?.map((b) => b.Stylesheet)))} | ${kb(median(col(rows, 'first', 'bytes')?.map((b) => b.Font)))} | ${kb(median(col(rows, 'first', 'bytes')?.map((b) => b.Image)))} | ${median(col(rows, 'first', 'counts')?.map((c) => Object.values(c).reduce((a, b) => a + b, 0)))} | ${kb(median(rows.map((r) => total(r, 'second'))))} | ${median(col(rows, 'second', 'clickable'))?.toFixed(0) ?? '—'} | ${median(col(rows, 'second', 'cacheHits')) ?? '—'} |`)
  }
}
await writeFile(path.join(outDir, `perf-${label}.md`), md.join('\n') + '\n')
console.log(md.join('\n'))
