#!/usr/bin/env node
// R78 transfer baseline: send files through the real main-chat path at
// throttled phone speeds, record what the screen shows, what the server got,
// and whether a mid-upload cut resumes. Same script runs before and after the
// fix; JSON + video land in --out.
//
//   node scripts/r78-transfer-measure.mjs --web http://127.0.0.1:4121 --api http://127.0.0.1:4120 \
//     --user ui-a --pass … --task <mainChatId> --uploads <data/storage/users/…/tasks/…/uploads> \
//     --out /srv/wonton/tmp/r78/out/before [--only slow4g-photo6]
//
// CDP treats throughput in bytes/s: slow 4G = 1.6 Mbps = 200 000, very bad =
// 300 kbps = 37 500. Wi-Fi runs unthrottled. The cut scenario stalls the
// connection for 10 s and restores it; a refresh scenario reloads mid-upload.
import { copyFile, mkdir, readdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const FIXTURES = process.env.R78_FIXTURES ?? '/srv/wonton/tmp/r78/fixtures'
const PLAYWRIGHT = fileURLToPath(new URL('../node_modules/playwright/index.mjs', import.meta.url))

function arg(name, fallback) {
  const at = process.argv.indexOf(`--${name}`)
  return at >= 0 ? process.argv[at + 1] : fallback
}

const WEB = arg('web')
const API = arg('api')
const USER = arg('user', 'ui-a')
const PASS = arg('pass', 'ui-a-pass-1202')
const TASK = arg('task')
const UPLOADS = arg('uploads')
const OUT = path.resolve(arg('out', process.env.R78_OUT ?? '/srv/wonton/tmp/r78/out/run'))
const ONLY = arg('only', '')
if (!WEB || !API || !TASK || !UPLOADS) {
  console.error('缺参数：--web --api --task --uploads')
  process.exit(2)
}

const NET = {
  wifi: { latency: 0, down: -1, up: -1 },
  slow4g: { latency: 150, down: 200_000, up: 200_000 },
  bad: { latency: 800, down: 37_500, up: 37_500 },
}

const SCENARIOS = [
  { id: 'wifi-photo6', net: 'wifi', files: ['photo-6mb.jpg'], text: 'R78 基线 Wi-Fi 6MB 照片' },
  { id: 'real-wifi', net: 'wifi', files: ['photo-real.jpg'], text: 'R78 基线 Wi-Fi 逼真照片' },
  { id: 'real-slow4g', net: 'slow4g', files: ['photo-real.jpg'], text: 'R78 基线慢 4G 逼真照片' },
  { id: 'real-bad', net: 'bad', files: ['photo-real.jpg'], text: 'R78 基线很差 逼真照片' },
  { id: 'slow4g-photo6', net: 'slow4g', files: ['photo-6mb.jpg'], text: 'R78 基线慢 4G 6MB 噪声照片（最差压缩）' },
  { id: 'bad-photo6', net: 'bad', files: ['photo-6mb.jpg'], text: 'R78 基线很差 6MB 照片' },
  { id: 'slow4g-pdf20', net: 'slow4g', files: ['doc-20mb.pdf'], text: 'R78 基线慢 4G 20MB PDF' },
  { id: 'slow4g-three', net: 'slow4g', files: ['img-a.jpg', 'img-b.jpg', 'img-c.jpg'], text: 'R78 基线慢 4G 三张图' },
  { id: 'slow4g-photo6-cut10', net: 'slow4g', files: ['photo-6mb.jpg'], text: 'R78 基线断网 10 秒', cutAfterMs: 5_000 },
  { id: 'slow4g-photo6-refresh', net: 'slow4g', files: ['photo-6mb.jpg'], text: 'R78 基线刷新恢复', reloadAfterMs: 3_000 },
]

await mkdir(OUT, { recursive: true })

async function login() {
  const response = await fetch(`${API}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: USER, password: PASS }),
  })
  if (!response.ok) throw new Error(`login ${response.status}`)
  const cookie = (response.headers.get('set-cookie') ?? '').split(';')[0]
  const [name, value] = cookie.split('=')
  return { name, value }
}

/** Bytes currently sitting in uploads/, split into finished files and .part. */
async function bytesOnDisk() {
  let done = 0
  let part = 0
  let files = 0
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const target = path.join(dir, entry.name)
      if (entry.isDirectory()) await walk(target)
      else {
        const info = await stat(target).catch(() => null)
        if (!info) continue
        if (entry.name.endsWith('.part')) part += info.size
        else {
          done += info.size
          files += 1
        }
      }
    }
  }
  await walk(UPLOADS)
  return { done, part, files }
}

async function serverHas(marker) {
  const response = await fetch(`${API}/api/tasks/${TASK}/events/history?after=0`, { headers: { cookie: cookieHeader } })
  if (!response.ok) { record('history-status', { status: response.status }); return null }
  const body = await response.json()
  const row = (body.events ?? []).find((event) => event.kind === 'message.user' && String(event.payload?.text ?? '').includes(marker))
  if (!row) return null
  return { attachments: Array.isArray(row.payload?.attachments) ? row.payload.attachments : [] }
}

const cookie = await login()
const cookieHeader = `${cookie.name}=${cookie.value}`
const { chromium } = await import(PLAYWRIGHT)
const browser = await chromium.launch()
const results = []
const RUN = Date.now().toString(36)
let record = () => undefined

for (const scenario of SCENARIOS) {
  if (ONLY && scenario.id !== ONLY) continue
  const net = NET[scenario.net]
  const dir = path.join(OUT, scenario.id)
  await mkdir(dir, { recursive: true })
  const before = await bytesOnDisk()
  const timeline = []
  record = (event, extra = {}) => timeline.push({ t: Date.now() - t0, event, ...extra })
  let t0 = Date.now()
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    recordVideo: { dir, size: { width: 390, height: 844 } },
  })
  await context.addCookies([{ name: cookie.name, value: cookie.value, url: WEB }])
  const page = await context.newPage()
  const video = page.video()
  const cdp = await context.newCDPSession(page)
  await cdp.send('Network.enable')
  const throttle = (offline = false, spec = net) =>
    cdp.send('Network.emulateNetworkConditions', {
      offline,
      latency: spec.latency,
      downloadThroughput: spec.down,
      uploadThroughput: spec.up,
      connectionType: spec.net === 'wifi' ? 'wifi' : 'cellular4g',
    })
  const shot = async (tag) => page.screenshot({ path: path.join(dir, `${tag}.png`) }).catch(() => undefined)
  const status = async () =>
    page.evaluate(() => {
      const pending = document.querySelector('[data-pending]')
      const retry = pending ? [...pending.querySelectorAll('button')].find((one) => one.textContent?.includes('重试')) : undefined
      return {
        pending: pending?.getAttribute('data-pending') ?? null,
        text: pending?.textContent?.slice(0, 120) ?? null,
        retry: retry !== undefined,
      }
    })

  let outcome = 'timeout'
  let delivered = null
  try {
    await page.goto(`${WEB}/`, { waitUntil: 'domcontentloaded' })
    const input = page.locator('textarea[placeholder="说点什么"], textarea[placeholder="继续追问"]')
    await input.waitFor({ timeout: 120_000 })
    await throttle()
    const chooser = page.locator('input[type=file]').first()
    await chooser.setInputFiles(scenario.files.map((name) => path.join(FIXTURES, name)))
    await input.fill(`${scenario.text} ${RUN}`)
    t0 = Date.now()
    await input.press('Enter')
    record('sent', await page.evaluate(() => { const n = document.querySelector('[data-pending]'); if (!n) return { pending: null }; const r = n.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), height: innerHeight, visible: r.top < innerHeight && r.bottom > 0 } }).catch(() => ({})))
    await shot('0-click')
    const deadline = t0 + 420_000
    let cutAt = scenario.cutAfterMs ? t0 + scenario.cutAfterMs : 0
    let reloadAt = scenario.reloadAfterMs ? t0 + scenario.reloadAfterMs : 0
    let cutDone = false
    let reloadDone = false
    let retried = false
    while (Date.now() < deadline) {
      const found = await serverHas(`${scenario.text} ${RUN}`)
      if (found) {
        delivered = found
        outcome = 'delivered'
        break
      }
      if (cutAt && !cutDone && Date.now() >= cutAt) {
        cutDone = true
        record('cut', await status())
        await shot('1-cut')
        await throttle(true)
        await page.waitForTimeout(10_000)
        await throttle()
        record('restored', await status())
        await shot('2-restored')
        cutAt = 0
      }
      if (reloadAt && !reloadDone && Date.now() >= reloadAt) {
        reloadDone = true
        record('reload', await status())
        // The reload itself is another boot; unthrottle so the dev bundle does
        // not eat the whole scenario, then throttle the resumed upload again.
        await throttle(false, NET.wifi)
        await page.reload({ waitUntil: 'domcontentloaded', timeout: 240_000 })
        await page.locator('textarea[placeholder="说点什么"], textarea[placeholder="继续追问"]').waitFor({ timeout: 120_000 })
        await throttle()
        await page.waitForTimeout(800)
        record('after-reload', await status())
        await shot('1-after-reload')
        await page.waitForTimeout(800)
        await page.locator('[data-pending] button').filter({ hasText: '重试' }).first().click().catch(() => undefined)
        record('click-retry', await status())
        reloadAt = 0
      }
      if (cutDone && !cutAt && !retried && Date.now() > t0 + 20_000) {
        const seen = await status()
        if (seen.retry) {
          retried = true
          record('click-retry', seen)
          await page.locator('[data-pending] button').filter({ hasText: '重试' }).first().click().catch(() => undefined)
        }
      }
      await page.waitForTimeout(250)
    }
    if (outcome !== 'delivered') {
      outcome = 'failed'
      record('final', await status())
      await shot('9-final')
    } else {
      record('delivered', { attachments: delivered.attachments })
      await page.waitForTimeout(1_200)
      await shot('8-delivered')
    }
  } catch (error) {
    outcome = `error: ${error.message}`
    await shot('9-error')
  }
  const after = await bytesOnDisk()
  const elapsed = delivered ? timeline.find((row) => row.event === 'delivered')?.t : Date.now() - t0
  const videoPath = await video?.path().catch(() => undefined)
  const result = {
    scenario: scenario.id,
    net: scenario.net,
    files: scenario.files,
    outcome,
    elapsedMs: elapsed,
    attachmentsDelivered: delivered?.attachments ?? [],
    serverBytes: { before, after, arrived: after.done + after.part - before.done - before.part },
    timeline,
  }
  results.push(result)
  await context.close()
  if (videoPath) await copyFile(videoPath, path.join(dir, 'video.webm')).catch(() => undefined)
  console.log(`${scenario.id}: ${outcome} ${elapsed ?? '-'}ms 收到 ${result.serverBytes.arrived}B`)
}

await browser.close()
await writeFile(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2))
console.log(`结果 ${path.join(OUT, 'results.json')}`)
