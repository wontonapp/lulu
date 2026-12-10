// Floating layers and bare pages stay clear of the status bar on a notched phone: Chromium fakes a 47px top and
// 34px bottom inset (the way a home-screen app sees them) and the opened dialog, the sign-in pages on a short
// screen, an opened select list and a bare error page are measured against it.
// Needs a built web app that proxies /api to a throwaway instance, and that instance's SQLite path (a chat message with an
// attachment, and the starter pet that spares the chat its picker, are put in by hand): BASE=http://127.0.0.1:<port> DB=<path> node e2e/safe-area-overlays.mjs
import { chromium } from 'playwright'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes, randomUUID } from 'node:crypto'

const BASE = process.env.BASE
const DB = process.env.DB
if (!BASE || !DB) throw new Error('给 BASE 和 DB')
const TOP = 47
const BOTTOM = 34

const browser = await chromium.launch()
const failures = []
const expect = (ok, text) => { if (!ok) failures.push(text) }

async function phone(width, height) {
  const context = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true, serviceWorkers: 'block' })
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: TOP, bottom: BOTTOM } })
  return { context, page }
}

// Signed-out pages: a short screen makes the form taller than the viewport.
for (const route of ['/login', '/register', '/login/forgot']) {
  const { context, page } = await phone(390, 360)
  await page.goto(`${BASE}${route}?_login=1`)
  const main = page.locator('main').first()
  await main.waitFor({ timeout: 20_000 })
  const box = await main.boundingBox()
  expect(box.y >= TOP - 0.5, `${route}: the form starts at ${box.y}, under the status bar (${TOP})`)
  await context.close()
}

// A fresh account is offered the starter picker, a tall centred dialog.
{
  const { context, page } = await phone(390, 700)
  const registered = await page.request.post(`${BASE}/api/auth/register`, { data: { username: `safe-${Date.now()}`, password: randomBytes(12).toString('hex'), displayName: '安全区' } })
  if (!registered.ok()) throw new Error(`register ${registered.status()}`)
  await page.goto(`${BASE}/pets`)
  const dialog = page.locator('[data-slot="dialog-content"]')
  await dialog.waitFor({ timeout: 20_000 })
  await page.waitForTimeout(500)
  const box = await dialog.boundingBox()
  expect(box.y >= TOP - 0.5, `dialog top ${box.y} is under the status bar (${TOP})`)
  expect(box.y + box.height <= 700 - BOTTOM + 0.5, `dialog bottom ${box.y + box.height} is over the home bar`)
  await page.keyboard.press('Escape')

  // A long list opened from a select: the default placing used to stretch it up to the screen edge.
  // Short enough that the place beside the trigger is the status bar's: the old centred list then ran up under it.
  await page.setViewportSize({ width: 390, height: 200 })
  await page.goto(`${BASE}/settings/profile`)
  await page.locator('#pref-timezone').click({ timeout: 20_000 })
  const list = page.locator('[data-slot="select-content"]')
  await list.waitFor()
  await page.waitForTimeout(500)
  const popup = await list.boundingBox()
  expect(popup.y >= TOP - 0.5, `select list top ${popup.y} is under the status bar (${TOP})`)
  expect(popup.height > 0, 'the select list has no height')
  expect(popup.y + popup.height <= 200 - BOTTOM + 0.5, `select list bottom ${popup.y + popup.height} is over the home bar (${200 - BOTTOM})`)
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 390, height: 700 })

  // A picture with an unbroken long name: the title must stay on one line and leave the corner button alone.
  const longName = `${'a'.repeat(100)}.png`
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const me = (await registered.json()).user.id
  await page.request.get(`${BASE}/api/agent`)
  const db = new DatabaseSync(DB)
  db.exec('PRAGMA busy_timeout = 5000')
  db.exec('PRAGMA foreign_keys = OFF')
  db.prepare("INSERT INTO pets (id, owner_id, character_id, name, via, source, status, created_at) VALUES (?,?,?,'小花','default','starter','active',?)").run(randomUUID(), me, randomUUID(), Date.now())
  const task = db.prepare("SELECT id FROM tasks WHERE user_id = ? AND kind = 'main'").get(me)?.id
  if (!task) throw new Error('没有主对话')
  const up = await page.request.post(`${BASE}/api/tasks/${task}/files/upload?path=uploads`, { multipart: { file: { name: longName, mimeType: 'image/png', buffer: png } } })
  if (!up.ok()) throw new Error(`upload ${up.status()}`)
  const round = randomUUID()
  const now = Date.now()
  const seq = db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM messages WHERE task_id = ?').get(task).seq + 1
  db.prepare("INSERT INTO rounds (id, task_id, status, started_at, finished_at) VALUES (?,?,'done',?,?)").run(round, task, now, now + 1)
  db.prepare('INSERT INTO messages (id, round_id, task_id, role, text, attachments, created_at, seq, sender_id) VALUES (?,?,?,?,?,?,?,?,?)').run(round, round, task, 'user', '看图', JSON.stringify([`uploads/${longName}`]), now, seq, me)
  db.close()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`${BASE}/`)
  await page.getByRole('button', { name: /看大图/ }).first().click({ timeout: 20_000 })
  const picture = page.locator('[data-slot="dialog-content"]')
  await picture.waitFor()
  await page.waitForTimeout(500)
  const fit = await picture.evaluate((box) => {
    const title = box.querySelector('[data-slot="dialog-title"]')
    const close = box.querySelector('[data-slot="dialog-close"]').getBoundingClientRect()
    const edge = box.getBoundingClientRect()
    const line = title.getBoundingClientRect()
    const lineHeight = Number.parseFloat(getComputedStyle(title).lineHeight)
    return { lines: Math.round(line.height / lineHeight), sideways: box.scrollWidth - box.clientWidth, ellipsis: getComputedStyle(title).textOverflow, titleRight: line.right - Number.parseFloat(getComputedStyle(title).paddingRight), closeLeft: close.left, closeRight: close.right, boxRight: edge.right, width: innerWidth }
  })
  expect(fit.sideways <= 1, `the picture dialog pans sideways by ${fit.sideways}px`)
  expect(fit.lines === 1, `the file name takes ${fit.lines} lines`)
  expect(fit.ellipsis === 'ellipsis', 'the long file name is not cut with an ellipsis')
  expect(fit.titleRight <= fit.closeLeft + 0.5, `the title (${fit.titleRight}) runs under the close button (${fit.closeLeft})`)
  expect(fit.closeRight <= fit.width && fit.closeRight <= fit.boxRight + 0.5, 'the close button is out of sight')
  await page.keyboard.press('Escape')

  // A project that does not exist ends in the bare error page.
  await page.goto(`${BASE}/projects/${randomUUID()}`)
  const title = page.locator('[data-error-state] > div').first()
  await title.waitFor({ timeout: 20_000 })
  const row = await title.boundingBox()
  expect(row.y >= TOP - 0.5, `error page starts at ${row.y}, under the status bar (${TOP})`)
  await context.close()
}

await browser.close()
if (failures.length) {
  console.error(failures.join('\n'))
  process.exit(1)
}
console.log('OK')
