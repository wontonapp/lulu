// Browser pass over the simulated relay: the box looks like it is behind
// someone else's IP, so the page must treat the visitor as public.
// Prereq: e2e/relay-sim.sh up, e2e/relay-check.sh (creates USER/TASK), then
// e2e/relay-sim.sh egress 127.0.0.9. Env: USER, PW, TASK, SHOTS.
import net from 'node:net'
import http from 'node:http'
import { chromium, webkit } from 'playwright'
import { mkdir } from 'node:fs/promises'

const Z = 'https://zing.atelier.test:17443'
const PAGE = 'https://page.atelier.test:17443'
const SHOTS = process.env.SHOTS
const PASSWORD = process.env.PW
const USER = process.env.USER
const TASK = process.env.TASK
const errors = []
const assert = (ok, msg) => { if (!ok) throw new Error(`ASSERT ${msg}`) }
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)

async function login(page, base) {
  await page.goto(`${base}/login`)
  await page.fill('#username', USER)
  await page.fill('#password', PASSWORD)
  await Promise.all([page.waitForURL(`${base}/`, { timeout: 20000 }), page.getByRole('button', { name: '登录', exact: true }).click()])
  await page.waitForLoadState('load')
  await page.waitForTimeout(1200)
}

function watch(page, tag) {
  page.on('console', (m) => { if (m.type() === 'error' || /mixed content/i.test(m.text())) errors.push(`${tag}: ${m.text()}`) })
  page.on('pageerror', (e) => errors.push(`${tag} pageerror: ${e.message}`))
}

async function main() {
  await mkdir(SHOTS, { recursive: true })
  // CONNECT proxy that sends every host to the sim relay port, so portless
  // preview URLs and WebKit (no resolver flag) both reach it.
  const proxy = http.createServer()
  proxy.on('connect', (req, socket, head) => {
    const upstream = net.connect(17443, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      upstream.write(head)
      upstream.pipe(socket)
      socket.pipe(upstream)
    })
    socket.on('error', () => upstream.destroy())
    upstream.on('error', () => socket.destroy())
  })
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve))
  const proxyPort = proxy.address().port
  for (const [name, engine] of [['chromium', chromium], ['webkit', webkit]]) {
    const browser = await engine.launch({
      ...(name === 'chromium' ? { args: ['--ignore-certificate-errors'] } : {}),
      proxy: { server: `http://127.0.0.1:${proxyPort}` },
    })
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 900 } })
    const page = await ctx.newPage()
    watch(page, name)
    // WebKit has no resolver flag: point it at the loopback through DNS-less URLs.
    const base = Z
    await page.goto(`${base}/login`)
    await page.getByText('注册只能在公司内网做').waitFor({ timeout: 8000 }).catch(() => undefined)
    const hint = await page.getByText('注册只能在公司内网做').isVisible().catch(() => false)
    assert(hint, 'public hint on login')
    assert((await page.getByText('没有账号，注册一个').count()) === 0, 'register link hidden')
    log('public login copy ok')
    await page.screenshot({ path: `${SHOTS}/${name}-login.png` })
    await login(page, base)
    assert(await page.evaluate(() => window.isSecureContext), 'secure context')
    log('source', await page.evaluate(async () => (await (await fetch('/api/source')).json()).source))
    // The URL carries no port; shift the preview name onto the sim relay port.
    // preview from the check task
    await page.goto(`${base}/t/${TASK}`)
    await page.waitForTimeout(1500)
    const open = page.getByLabel('展开电脑面板')
    if (await open.isVisible().catch(() => false)) await open.click()
    await page.getByRole('tab', { name: '预览' }).click({ force: true })
    const frameEl = page.locator('iframe[title="网页预览"]')
    await frameEl.waitFor({ timeout: 20000 })
    const src = await frameEl.getAttribute('src')
    log('iframe', src)
    assert(src.startsWith('https://page.atelier.test'), 'preview on page.atelier.test')
    let frame = null
    const until = Date.now() + 30000
    while (!frame && Date.now() < until) {
      frame = page.frames().find((f) => f.url().startsWith('https://page.atelier.test'))
      if (!frame) await page.waitForTimeout(300)
    }
    log('frames', page.frames().map((f) => f.url()))
    log('recent errors', errors.slice(-4))
    assert(frame, 'frame attached')
    await frame.waitForLoadState('domcontentloaded')
    assert(((await frame.evaluate(() => document.body?.innerText ?? '')).length) > 0, 'preview body')
    // The preview page must not hold the session, and its requests are cross-site.
    const frameCookies = await frame.evaluate(() => document.cookie)
    log('frame document.cookie', JSON.stringify(frameCookies))
    assert(!/atelier\.session_token|__Host-atelier/.test(frameCookies), 'no session readable in the frame')
    const crossPost = await frame.evaluate(async (taskId) => {
      // No CORS to preview origins any more: a credentialed read must fail and
      // a bare POST must reach the server but stay opaque to the page.
      const read = await fetch(`https://zing.atelier.test:17443/api/tasks/${taskId}/events/history`, { credentials: 'include' }).then(
        () => 'readable', () => 'opaque')
      const write = await fetch(`https://zing.atelier.test:17443/api/tasks/${taskId}/messages?ticket=x`, {
        method: 'POST', credentials: 'include', mode: 'no-cors', headers: { 'content-type': 'application/json' }, body: '{"text":"from preview"}',
      }).then((r) => r.type).catch(() => 'failed')
      return { read, write }
    }, TASK)
    log('cross-site GET/POST', crossPost.read, crossPost.write)
    assert(crossPost.read === 'opaque', 'credentialed GET unreadable to the preview')
    assert(crossPost.write === 'opaque', 'cross POST went out opaque')
    // A planted Domain=atelier.test cookie must not beat the real session.
    await page.evaluate(() => { document.cookie = 'atelier.session_token=planted; Domain=atelier.test; Path=/; Secure; SameSite=Lax' })
    const me = await page.evaluate(async () => (await fetch('/api/auth/me', { credentials: 'include' })).json())
    log('me after planting', me.user?.username)
    assert(me.user?.username === USER, 'planted cookie does not switch identity')
    // WebSocket opened from the preview origin is cross-site and must be refused.
    const wsStatus = await frame.evaluate((taskId) => new Promise((resolve) => {
      const sock = new WebSocket(`wss://zing.atelier.test:17443/api/tasks/${taskId}/browser/screen`)
      sock.onopen = () => setTimeout(() => { resolve(sock.readyState === 1 ? 'open' : 'closed-after-open') }, 1500)
      sock.onclose = (e) => resolve(`close ${e.code}`)
      sock.onerror = () => resolve('error')
      setTimeout(() => resolve('timeout'), 8000)
    }), TASK)
    log('cross-site WS', wsStatus)
    // 1006 also happens when the sandbox is absent; 1008 is the origin verdict.
    assert(wsStatus !== 'open', 'cross-site WS refused')
    await page.screenshot({ path: `${SHOTS}/${name}-public.png` })
    await ctx.close()
    await browser.close()
  }
  const bad = errors.filter((e) => /mixed content/i.test(e))
  proxy.close()
  console.log('RESULT', JSON.stringify({ errors: errors.length, mixed: bad.length }))
  for (const e of errors.slice(0, 10)) log(e)
}

main().catch((e) => { console.error?.(e); console.log('FAILED', e.message); process.exit(1) })
