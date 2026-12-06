// Element picking end to end. Prepare a task whose public page has #buy, let
// the Agent publish it, then run: node e2e/pick.mjs <taskId> <cookie-jar>
// PICK_BASE points at the web entry (default http://127.0.0.1:3139).
import fs from 'node:fs'
import { chromium } from 'playwright'

const ID = process.argv[2]
const BASE = process.env.PICK_BASE ?? 'http://127.0.0.1:3139'
const jar = fs.readFileSync(process.argv[3] ?? '.data-a23/cookies.txt', 'utf8').split('\n')
  .filter((l) => l.trim() && !l.startsWith('# ') && !l.startsWith('#\t') && !l.startsWith('# https') && !l.startsWith('# Netscape'))
  .map((l) => l.replace(/^#HttpOnly_/, '').split('\t')).filter((p) => p.length >= 7)
const cookies = jar.map((p) => ({ name: p[5], value: p[6], domain: '127.0.0.1', path: '/', httpOnly: true }))
const out = { checks: {} }

;(async () => {
  const browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await context.addCookies(cookies)
  const page = await context.newPage()
  await page.goto(`${BASE}/t/${ID}`, { waitUntil: 'networkidle' }).catch(() => {})
  const expand = page.getByRole('button', { name: '展开电脑面板' })
  if ((await expand.count()) > 0) await expand.click()
  await page.waitForTimeout(500)
  await page.getByRole('tab', { name: '预览' }).click()
  const frameHandle = await page.waitForSelector('iframe[title="网页预览"]')
  const frame = await frameHandle.contentFrame()
  await frame.waitForLoadState('domcontentloaded')

  // Cross-origin isolation: no parent DOM, /api not the app's JSON, storage works.
  out.checks.isolation = await frame.evaluate(async () => {
    let parentBlocked = false
    try { void window.parent.document } catch { parentBlocked = true }
    const api = await fetch('/api/tasks').then((r) => ({ status: r.status, type: r.headers.get('content-type') })).catch(() => ({ status: 0 }))
    let storage = false
    try { localStorage.setItem('zing-test', '1'); storage = localStorage.getItem('zing-test') === '1' } catch {}
    return { parentBlocked, api, storage, origin: location.origin }
  })

  await page.getByRole('button', { name: '选取元素' }).waitFor({ state: 'visible' })
  await page.waitForFunction(() => {
    const button = document.querySelector('button[aria-label="选取元素"]')
    return button && !button.disabled
  })
  await page.getByRole('button', { name: '选取元素' }).click()
  await page.waitForTimeout(300)
  out.checks.picking = await page.locator('text=选取中').count() === 1

  await frame.locator('#buy').click()
  const chip = page.locator('span', { hasText: '<button' }).first()
  await chip.waitFor({ timeout: 5_000 })
  out.checks.chip = (await chip.textContent())?.includes('立即购买') ?? false
  await page.screenshot({ path: `${process.env.PICK_SHOTS ?? '.data-a23'}/desk-picked.png` })

  await page.locator('textarea:visible').last().fill('把这个按钮改成蓝色，文字改成「立即开始」')
  await page.getByRole('button', { name: '发送' }).click()
  await page.waitForTimeout(600)

  // Agent gets a fresh preview; wait for the new button text.
  let changed = false
  for (let i = 0; i < 240; i += 1) {
    const frames = page.frames().filter((f) => f !== page.mainFrame())
    for (const f of frames.reverse()) {
      const text = await f.locator('#buy').textContent().catch(() => null)
      if (text?.includes('立即开始')) { changed = true; break }
    }
    if (changed) break
    await page.waitForTimeout(1_000)
  }
  out.checks.agentApplied = changed
  const latest = page.frames().filter((f) => f !== page.mainFrame()).at(-1)
  out.checks.blue = latest ? await latest.locator('#buy').evaluate((el) => getComputedStyle(el).backgroundColor).catch(() => '') : ''
  out.checks.rawHidden = (await page.locator('text=<zing-picks>').count()) === 0
  await page.screenshot({ path: `${process.env.PICK_SHOTS ?? '.data-a23'}/desk-after.png` })

  // Phone: pick a second element, must land back on chat with a chip.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  await phone.addCookies(cookies)
  const small = await phone.newPage()
  await small.goto(`${BASE}/t/${ID}`, { waitUntil: 'networkidle' }).catch(() => {})
  await small.getByRole('button', { name: '电脑' }).click()
  await small.getByRole('tab', { name: '预览' }).click()
  const mobileFrameHandle = await small.waitForSelector('iframe[title="网页预览"]')
  const mobileFrame = await mobileFrameHandle.contentFrame()
  await small.waitForFunction(() => {
    const button = document.querySelector('button[aria-label="选取元素"]')
    return button && !button.disabled
  })
  await small.getByRole('button', { name: '选取元素' }).click()
  await mobileFrame.locator('#buy').tap()
  await small.waitForTimeout(800)
  const chatVisible = await small.getByRole('button', { name: '对话' }).count()
  const mobileChip = await small.locator('span', { hasText: '<button' }).count()
  const composerVisible = await small.locator('textarea:visible').count()
  out.checks.mobile = chatVisible > 0 && mobileChip > 0 && composerVisible > 0
  await small.screenshot({ path: `${process.env.PICK_SHOTS ?? '.data-a23'}/phone-picked.png` })

  out.ok = out.checks.isolation.parentBlocked && out.checks.isolation.storage && out.checks.isolation.api.status !== 200 &&
    out.checks.picking && out.checks.chip && out.checks.agentApplied && out.checks.blue !== '' && out.checks.blue !== 'rgb(204, 51, 51)' &&
    out.checks.rawHidden && out.checks.mobile
  console.log(JSON.stringify(out, null, 2))
  await browser.close()
  process.exit(out.ok ? 0 : 1)
})().catch(async (error) => {
  console.error(error)
  process.exit(2)
})
