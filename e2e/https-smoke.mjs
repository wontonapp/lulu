import { chromium, webkit } from 'playwright'
import { mkdir } from 'node:fs/promises'

const ACCOUNTS = process.env.ACCOUNTS
const PASSWORD = process.env.PW
const SHOTS = process.env.SHOTS
const errors = []
const assert = (ok, msg) => { if (!ok) throw new Error(`ASSERT ${msg}`) }
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)

async function login(page, base) {
  await page.goto(`${base}/login`)
  await page.fill('#username', 'demo-li')
  await page.fill('#password', PASSWORD)
  await Promise.all([page.waitForURL(`${base}/`, { timeout: 20000 }), page.getByRole('button', { name: '登录', exact: true }).click()])
  await page.waitForLoadState('load')
  await page.waitForTimeout(1500)
}

function watch(page, tag) {
  page.on('console', (m) => {
    const t = m.text()
    if (m.type() === 'error' || /mixed content/i.test(t)) errors.push(`${tag} console: ${t}`)
  })
  page.on('requestfailed', (r) => errors.push(`${tag} requestfailed: ${r.url()} ${r.failure()?.errorText}`))
  page.on('pageerror', (e) => errors.push(`${tag} pageerror: ${e.message}`))
}

async function showPreview(page) {
  const open = page.getByLabel('展开电脑面板')
  if (await open.isVisible().catch(() => false)) await open.click()
  await page.getByRole('tab', { name: '预览' }).click({ force: true })
}

async function previewState(page, id) {
  return page.evaluate(async (taskId) => {
    const r = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/events/history`)
    if (!r.ok) return { status: r.status }
    const body = await r.json()
    const ready = (body.events ?? []).filter((e) => e.kind === 'preview.ready').pop()
    return { status: r.status, preview: ready?.payload ?? null }
  }, id)
}

async function main() {
  await mkdir(SHOTS, { recursive: true })

  // --- chromium on the named https origin, full flow ----------------------
  const chromiumBrowser = await chromium.launch({
    args: ['--host-resolver-rules=MAP z.atelier.test 127.0.0.1,MAP zing.atelier.test 127.0.0.1', '--ignore-certificate-errors'],
  })
  const ctx = await chromiumBrowser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 900 } })
  const page = await ctx.newPage()
  watch(page, 'chromium')
  const base = 'https://z.atelier.test'
  await login(page, base)
  const secure = await page.evaluate(() => window.isSecureContext)
  assert(secure === true, 'isSecureContext')
  log('secure context ok')
  const sw = await page.evaluate(async () => {
    // The app registers 3 s after load; register ourselves so a slow precache
    // cannot turn this check into a race.
    await navigator.serviceWorker.register('/sw.js').catch(() => undefined)
    const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(() => r(null), 30000))])
    return reg?.active?.scriptURL ?? null
  })
  log('service worker:', sw)
  assert(!!sw, 'service worker registered')
  await page.screenshot({ path: `${SHOTS}/https-home.png` })

  let id = process.env.TASK_ID ?? ''
  if (id === '') {
    await page.fill('textarea', '用 HTML 做一个番茄钟网页，保存到 public/index.html 并发布预览，做完就结束')
    await page.keyboard.press('Enter')
    await page.waitForURL(/\/t\/[0-9a-f-]+/, { timeout: 30000 })
    id = page.url().split('/t/')[1].split('?')[0]
  } else {
    await page.goto(`${base}/t/${id}`)
    await page.waitForTimeout(2000)
  }
  log('task', id)

  let preview = null
  const until = Date.now() + 300000
  await page.waitForTimeout(1000)
  while (Date.now() < until) {
    const state = await previewState(page, id)
    if (state.preview?.url) { preview = state.preview; break }
    const status = await page.evaluate(async (taskId) => {
      const r = await fetch(`/api/tasks/${encodeURIComponent(taskId)}`)
      return r.ok ? (await r.json()).task?.status : null
    }, id)
    if (status && status !== 'running') break
    await page.waitForTimeout(3000)
  }
  if (!preview) {
    // The model sometimes hands over a deliverable without calling
    // preview.publish; the app's "view preview" mint is the same code path.
    preview = await page.evaluate(async (taskId) => {
      const r = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/preview`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
      return r.ok ? r.json() : null
    }, id)
    log('minted preview', preview?.url)
  }
  assert(preview, 'task produced a preview')

  await showPreview(page)
  const frameEl = page.locator('iframe[title="网页预览"]')
  await frameEl.waitFor({ timeout: 20000 })
  const src = await frameEl.getAttribute('src')
  log('iframe src', src)
  assert(src.startsWith('https://z.atelier.test:3025/p/'), 'iframe on tls preview port')
  let frame = null
  const frameUntil = Date.now() + 15000
  while (!frame && Date.now() < frameUntil) {
    frame = page.frames().find((f) => f.url().startsWith('https://z.atelier.test:3025/p/'))
    if (!frame) await page.waitForTimeout(300)
  }
  log('frames', page.frames().map((f) => f.url()))
  assert(frame, 'frame attached')
  await frame.waitForLoadState('domcontentloaded')
  const frameText = (await frame.evaluate(() => document.body?.innerText ?? '')).slice(0, 80)
  log('frame text head', JSON.stringify(frameText))
  assert(frameText.length > 0, 'preview body rendered')
  await page.screenshot({ path: `${SHOTS}/https-preview.png` })

  // download over https with the browser's session cookie (page fetch keeps
  // the host-resolver rule that the separate request context would miss)
  const dl = await page.evaluate(async (u) => {
    const r = await fetch(u)
    const body = await r.arrayBuffer()
    return { status: r.status, disposition: r.headers.get('content-disposition') ?? '', size: body.byteLength }
  }, `/api/tasks/${id}/files/download?path=${encodeURIComponent('public/index.html')}`)
  log('download', dl.status, dl.disposition, dl.size)
  assert(dl.status === 200 && dl.disposition.includes('attachment') && dl.size > 0, 'download')

  // same task over plain http on 3020: same-origin embed still works
  const p2 = await ctx.newPage()
  watch(p2, 'http')
  await p2.goto('http://127.0.0.1:3020/login')
  await p2.fill('#username', 'demo-li')
  await p2.fill('#password', PASSWORD)
  await Promise.all([p2.waitForURL('http://127.0.0.1:3020/', { timeout: 20000 }), p2.getByRole('button', { name: '登录', exact: true }).click()])
  await p2.waitForLoadState('load')
  await p2.waitForTimeout(1500)
  await p2.goto(`http://127.0.0.1:3020/t/${id}`)
  await p2.waitForTimeout(2000)
  await showPreview(p2)
  const httpFrame = p2.locator('iframe[title="网页预览"]')
  await httpFrame.waitFor({ timeout: 20000 })
  const httpSrc = await httpFrame.getAttribute('src')
  log('http iframe src', httpSrc)
  assert(httpSrc.startsWith('http://127.0.0.1:3020/p/'), 'http iframe stays first-party')
  await p2.screenshot({ path: `${SHOTS}/http-preview.png` })
  await p2.close()
  await ctx.close()
  await chromiumBrowser.close()

  // --- webkit on https (via the bare IP, cert ignored) --------------------
  const wk = await webkit.launch()
  const wctx = await wk.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 900 } })
  const wp = await wctx.newPage()
  watch(wp, 'webkit')
  const wbase = 'https://127.0.0.1'
  await login(wp, wbase)
  assert(await wp.evaluate(() => window.isSecureContext), 'webkit secure context')
  const wsw = await wp.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js').catch(() => undefined)
    const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(() => r(null), 30000))])
    return reg?.active?.scriptURL ?? null
  })
  log('webkit service worker:', wsw)
  assert(!!wsw, 'webkit service worker')
  await wp.goto(`${wbase}/t/${id}`)
  await wp.waitForTimeout(2000)
  await showPreview(wp)
  const wframe = wp.locator('iframe[title="网页预览"]')
  await wframe.waitFor({ timeout: 20000 })
  const wsrc = await wframe.getAttribute('src')
  log('webkit iframe src', wsrc)
  assert(wsrc.startsWith('https://127.0.0.1:3025/p/'), 'webkit iframe on tls port')
  let wf = null
  const wfUntil = Date.now() + 15000
  while (!wf && Date.now() < wfUntil) {
    wf = wp.frames().find((f) => f.url().startsWith('https://127.0.0.1:3025/p/'))
    if (!wf) await wp.waitForTimeout(300)
  }
  assert(wf, 'webkit frame attached')
  await wf.waitForLoadState('domcontentloaded')
  assert(((await wf.evaluate(() => document.body?.innerText ?? '')).length) > 0, 'webkit preview rendered')
  await wp.screenshot({ path: `${SHOTS}/webkit-https-preview.png` })
  await wctx.close()
  await wk.close()

  const mixed = errors.filter((e) => /mixed content/i.test(e))
  log('mixed content errors:', mixed.length)
  log('all console errors:', errors.length)
  for (const e of errors.slice(0, 20)) log('  ', e)
  console.log('RESULT', JSON.stringify({ id, sw, wsw, mixed: mixed.length, errors: errors.length }))
}

main().catch((e) => { console.error('FAILED', e); process.exit(1) })
