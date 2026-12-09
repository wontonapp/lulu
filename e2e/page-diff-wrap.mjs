// Comparing two versions of a page: every line can be read to its end at each
// phone width and on a desktop, a folded line keeps its sign column and its
// colour, and the page itself never scrolls sideways. The version picker on
// the page shows its whole label.
// Needs a throwaway API/web pair, its SQLite path and artifacts folder:
// BASE=... DB=... ARTIFACTS=... node e2e/page-diff-wrap.mjs
import { chromium } from 'playwright'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, writeFileSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import path from 'node:path'

const { BASE, DB, ARTIFACTS, SHOTS } = process.env
if (!BASE || !DB || !ARTIFACTS) throw new Error('给 BASE、DB 和 ARTIFACTS')
const long = `<canvas id="stage" width="960" height="540" style="background: linear-gradient(180deg, #101820 0%, #1f3044 55%, #f2aa4c 100%); border-radius: 16px; touch-action: none"></canvas>`
const unbroken = `const palette = '${'ff8800'.repeat(40)}'`
const page = (extra) => `<!doctype html>\n<html>\n<body>\n${extra}\n<script src="assets/a_very_long_folder_name_for_the_bouncing_ball_demo/ball.js"></script>\n</body>\n</html>\n`

const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', colorScheme: process.env.DARK ? 'dark' : 'light' })
const tab = await context.newPage()
const registered = await tab.request.post(`${BASE}/api/auth/register`, { data: { username: `diffwrap-${Date.now()}`, password: randomBytes(12).toString('hex'), displayName: '对比' } })
if (!registered.ok()) throw new Error(`register ${registered.status()}`)
const userId = (await registered.json()).user.id
await tab.request.get(`${BASE}/api/agent`)
const db = new DatabaseSync(DB)
db.exec('PRAGMA foreign_keys = OFF')
const now = Date.now()
db.prepare("INSERT INTO pets (id, owner_id, character_id, name, via, source, status, created_at) VALUES (?,?,?,'小花','default','starter','active',?)").run(randomUUID(), userId, randomUUID(), now)
const task = db.prepare("SELECT id FROM tasks WHERE user_id = ? AND kind = 'main'").get(userId)?.id
if (!task) throw new Error('没有主对话')
const pageId = randomUUID()
db.prepare('INSERT INTO pages (id, owner_id, task_id, title, current_version, created_at, updated_at, deleted_at) VALUES (?,?,?,?,18,?,?,NULL)').run(pageId, userId, task, '小球弹跳', now, now)
for (let version = 1; version <= 18; version += 1) db.prepare('INSERT INTO page_versions (page_id, version, created_at, bytes, manifest_json) VALUES (?,?,?,4200,NULL)').run(pageId, version, now + version)
db.close()
for (const [version, extra] of [[17, '<p>球</p>'], [18, `${long}\n${unbroken}`]]) {
  const dir = path.join(ARTIFACTS, 'pages', pageId, `v${version}`)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'index.html'), page(extra))
}

for (const [width, height] of [[360, 780], [375, 812], [390, 844], [430, 932], [1440, 900]]) {
  await tab.setViewportSize({ width, height })
  await tab.goto(`${BASE}/pages/${pageId}/compare`)
  const added = tab.locator('[data-line="+"]')
  await added.first().waitFor({ timeout: 20_000 })
  const seen = await tab.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-line]')]
    const box = (node) => node.getBoundingClientRect()
    const frame = box(rows[0].parentElement)
    const signs = new Set(rows.map((row) => Math.round(box(row.firstElementChild).left)))
    const out = rows.filter((row) => { const range = document.createRange(); range.selectNodeContents(row.lastElementChild); return [...range.getClientRects()].some((one) => one.right > frame.right + 1) }).length
    const uncovered = rows.filter((row) => box(row.lastElementChild).bottom > box(row).bottom + 1 || box(row).right < frame.right - 1).length
    const line = parseFloat(getComputedStyle(rows[0]).lineHeight)
    const folded = rows.filter((row) => box(row).height > line * 1.5).length
    return { page: document.documentElement.scrollWidth - document.documentElement.clientWidth, signs: signs.size, out, uncovered, folded, sideways: rows[0].parentElement.scrollWidth - rows[0].parentElement.clientWidth }
  })
  if (seen.page > 0) throw new Error(`${width}: 页面能横向滚动（多出 ${seen.page}）`)
  if (seen.out > 0 && seen.sideways <= 0) throw new Error(`${width}: 有 ${seen.out} 行右边读不到`)
  if (seen.signs !== 1) throw new Error(`${width}: 加减号没有对齐成一列`)
  if (seen.uncovered > 0) throw new Error(`${width}: 有 ${seen.uncovered} 行底色没盖满`)
  if (width < 500 && seen.folded === 0 && seen.sideways <= 0) throw new Error(`${width}: 长行既没折行也不能滚`)
  if (SHOTS) await tab.screenshot({ path: `${SHOTS}/diff-${width}-${process.env.DARK ? 'dark' : 'light'}.png` })

  await tab.goto(`${BASE}/pages/${pageId}`)
  const picker = tab.getByRole('combobox', { name: '版本' })
  await picker.waitFor({ timeout: 20_000 })
  const label = await picker.evaluate((node) => { const value = node.querySelector('[data-slot="select-value"]') ?? node.firstElementChild; return { cut: value.scrollWidth - value.clientWidth, text: value.textContent, right: node.getBoundingClientRect().right } })
  if (label.cut > 0 || !label.text.includes('18')) throw new Error(`${width}: 版本下拉没显示全（${label.text}，少 ${label.cut}）`)
  if (label.right > width) throw new Error(`${width}: 版本下拉伸出屏幕`)
  if (SHOTS) await tab.screenshot({ path: `${SHOTS}/picker-${width}-${process.env.DARK ? 'dark' : 'light'}.png` })
  console.log(`${width}: ok`)
}
await browser.close()
