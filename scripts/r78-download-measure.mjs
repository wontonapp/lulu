#!/usr/bin/env node
// R78 download baseline: full image, first paint, interrupted download and
// retry, cache hit, cache expiry. Bytes come from CDP Network.dataReceived.
//
//   node scripts/r78-download-measure.mjs --web … --api … --user … --pass … --task … --photo uploads/x.jpg --pdf uploads/y.pdf --out DIR
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PLAYWRIGHT = fileURLToPath(new URL('../node_modules/playwright/index.mjs', import.meta.url))
const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`)
  return at >= 0 ? process.argv[at + 1] : fallback
}
const WEB = arg('web')
const API = arg('api')
const USER = arg('user', 'ui-a')
const PASS = arg('pass', 'ui-a-pass-1202')
const TASK = arg('task')
const PHOTO = arg('photo')
const PDF = arg('pdf')
const OUT = path.resolve(arg('out', '/srv/wonton/tmp/r78/out/download'))
if (!WEB || !API || !TASK || !PHOTO || !PDF) {
  console.error('缺参数：--web --api --task --photo --pdf')
  process.exit(2)
}
await mkdir(OUT, { recursive: true })

const login = async () => {
  const response = await fetch(`${API}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: USER, password: PASS }),
  })
  if (!response.ok) throw new Error(`login ${response.status}`)
  const [name, value] = (response.headers.get('set-cookie') ?? '').split(';')[0].split('=')
  return { name, value }
}

const cookie = await login()
const { chromium } = await import(PLAYWRIGHT)
const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, recordVideo: { dir: OUT, size: { width: 390, height: 844 } } })
await context.addCookies([{ name: cookie.name, value: cookie.value, url: WEB }])
const page = await context.newPage()
const cdp = await context.newCDPSession(page)
await cdp.send('Network.enable')
let received = 0
let targetUrl = ''
const requestUrls = new Map()
cdp.on('Network.responseReceived', (event) => requestUrls.set(event.requestId, event.response.url))
cdp.on('Network.dataReceived', (event) => {
  if (targetUrl && requestUrls.get(event.requestId) === targetUrl) received += event.dataLength
})
cdp.on('Network.loadingFinished', (event) => requestUrls.delete(event.requestId))

const throttle = (spec) =>
  cdp.send('Network.emulateNetworkConditions', { offline: false, latency: spec.latency, downloadThroughput: spec.down, uploadThroughput: spec.up, connectionType: 'cellular4g' })
const SLOW4G = { latency: 150, down: 200_000, up: 200_000 }

const results = []
const record = async (name, run) => {
  received = 0
  const started = Date.now()
  const value = await run()
  results.push({ name, ms: Date.now() - started, received, ...value })
  console.log(`${name}: ${Date.now() - started}ms ${received}B`, value?.status ?? '')
}

const headers = async (url) => {
  const response = await fetch(url, { headers: { cookie: `${cookie.name}=${cookie.value}` } })
  const raws = {}
  for (const [key, value] of response.headers) raws[key] = value
  await response.body?.cancel()
  return raws
}

const url = (rel) => `${WEB}/api/tasks/${TASK}/files/content?path=${encodeURIComponent(rel)}&r=${Date.now()}`

// Same-origin page so page.evaluate can fetch with the login cookie.
await page.goto(`${WEB}/t/${TASK}`, { waitUntil: 'domcontentloaded', timeout: 120_000 })
await page.locator('textarea[placeholder="说点什么"], textarea[placeholder="继续追问"]').waitFor({ timeout: 120_000 })
await throttle(SLOW4G)

const photoUrl = url(PHOTO)
const pdfUrl = url(PDF)

await record('photo-headers', async () => ({ headers: await headers(photoUrl) }))

await record('photo-image-load', async () => {
  targetUrl = photoUrl
  return page.evaluate(async (src) => {
    const image = new Image()
    const done = new Promise((resolve) => {
      image.onload = () => resolve({ ok: true, w: image.naturalWidth, h: image.naturalHeight })
      image.onerror = () => resolve({ ok: false })
    })
    image.src = src
    document.body.append(image)
    return done
  }, photoUrl)
})
await page.waitForTimeout(1_500)

await record('photo-repeat-cached', async () => {
  targetUrl = photoUrl
  return page.evaluate(async (src) => {
    const response = await fetch(src)
    const body = await response.arrayBuffer()
    return { status: response.status, length: body.byteLength, cache: response.headers.get('age') }
  }, photoUrl)
})
await page.waitForTimeout(62_000)

await record('photo-after-60s', async () => {
  targetUrl = photoUrl
  return page.evaluate(async (src) => {
    const response = await fetch(src)
    const body = await response.arrayBuffer()
    return { status: response.status, length: body.byteLength }
  }, photoUrl)
})

await record('pdf-abort-3s', async () => {
  targetUrl = pdfUrl
  return page.evaluate(async (src) => {
    const controller = new AbortController()
    let loaded = 0
    setTimeout(() => controller.abort(), 3_000)
    try {
      const response = await fetch(src, { signal: controller.signal })
      const reader = response.body.getReader()
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        loaded += value.byteLength
      }
      return { status: response.status, completed: true, loaded }
    } catch {
      return { status: 0, completed: false, loaded }
    }
  }, pdfUrl)
})

await record('pdf-retry', async () => {
  targetUrl = pdfUrl
  return page.evaluate(async (src) => {
    const response = await fetch(src)
    const reader = response.body.getReader()
    let loaded = 0
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      loaded += value.byteLength
    }
    return { status: response.status, loaded }
  }, pdfUrl)
})

const video = page.video()
await context.close()
await browser.close()
const videoPath = await video?.path().catch(() => undefined)
if (videoPath) {
  const { copyFile } = await import('node:fs/promises')
  await copyFile(videoPath, path.join(OUT, 'video.webm')).catch(() => undefined)
}
await writeFile(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2))
console.log(path.join(OUT, 'results.json'))
