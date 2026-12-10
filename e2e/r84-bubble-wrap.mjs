// Long runs stay inside a bubble; tables and code blocks still scroll alone.
// Needs a throwaway API/web pair and its SQLite path: BASE=... DB=... node e2e/r84-bubble-wrap.mjs
import { chromium } from 'playwright'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'

const BASE = process.env.BASE
const DB = process.env.DB
if (!BASE || !DB) throw new Error('给 BASE 和 DB')
const link = `https://example.com/${'a'.repeat(282)}`
const md = `长链接 [${link}](${link})\n\n行内 \`${'b'.repeat(120)}\`\n\n| 列 | 值 |\n| --- | --- |\n| a | ${'c'.repeat(80)} |\n\n\`\`\`\n${'d'.repeat(160)}\n\`\`\``

const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
const page = await context.newPage()
const user = `wrap-${Date.now()}`
const registered = await page.request.post(`${BASE}/api/auth/register`, { data: { username: user, password: 'pass-1208-ok', displayName: '换行' } })
if (!registered.ok()) throw new Error(`register ${registered.status()}`)
const userId = (await registered.json()).user.id
const db = new DatabaseSync(DB)
db.exec('PRAGMA foreign_keys = OFF')
db.prepare("INSERT INTO pets (id, owner_id, character_id, name, via, source, status, created_at) VALUES (?,?,?,'小花','default','starter','active',?)").run(randomUUID(), userId, randomUUID(), Date.now())
const task = (await (await page.request.post(`${BASE}/api/tasks`, { data: { prompt: '看链接' } })).json()).task.id
const round = db.prepare('SELECT id FROM rounds WHERE task_id = ? LIMIT 1').get(task).id
await page.request.post(`${BASE}/api/tasks/${task}/messages`, { data: { text: link } })
const now = Date.now()
const message = randomUUID()
const seq = db.prepare('SELECT MAX(seq) AS seq FROM messages WHERE task_id = ?').get(task).seq + 1
db.prepare("INSERT INTO messages (id, round_id, task_id, role, text, created_at, seq) VALUES (?,?,?,'assistant',?,?,?)").run(message, round, task, md, now, seq)
db.prepare("INSERT INTO bubbles (id, round_id, task_id, type, text, created_at) VALUES (?,?,?,'text',?,?)").run(randomUUID(), round, task, md, now)
db.close()

for (const [width, height] of [[390, 844], [1440, 900]]) {
  await page.setViewportSize({ width, height })
  await page.goto(`${BASE}/t/${task}`)
  await page.locator('table').waitFor({ timeout: 20_000 })
  const bubbles = page.locator('[data-bubble]')
  const userBubble = bubbles.filter({ hasText: link }).first()
  await userBubble.waitFor()
  const checkWrapped = async (node, label, edge) => {
    const geometry = await node.evaluate((element) => {
      const rect = element.getBoundingClientRect()
      return { right: rect.right, height: rect.height, line: parseFloat(getComputedStyle(element).lineHeight), lines: element.getClientRects().length }
    })
    if (geometry.right > edge + 1) throw new Error(`${width}: ${label} 右缘 ${geometry.right} 出屏`)
    if (geometry.height <= geometry.line * 1.5 && geometry.lines < 2) throw new Error(`${width}: ${label} 没有折行`)
  }
  await checkWrapped(userBubble, '用户长链接气泡', width)
  const answer = bubbles.filter({ has: page.locator('a[href^="https://example.com/"]') }).last()
  await answer.waitFor()
  const answerEdge = (await answer.boundingBox()).x + (await answer.boundingBox()).width
  await checkWrapped(answer.locator('a[href^="https://example.com/"]'), 'Markdown 长链接', answerEdge)
  await checkWrapped(answer.locator(':not(pre) > code').first(), 'Markdown 行内代码', answerEdge)
  const pageOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)
  if (pageOverflow) throw new Error(`${width}: 页面横向滚动`)
  const tableScrolls = await page.locator('table').last().evaluate((node) => {
    const box = node.parentElement
    return box !== null && box.scrollWidth > box.clientWidth
  })
  if (!tableScrolls) throw new Error(`${width}: 表格没有横向滚动`)
  const preScrolls = await page.locator('pre').last().evaluate((node) => node.scrollWidth > node.clientWidth)
  if (!preScrolls) throw new Error(`${width}: 代码块没有横向滚动`)
  console.log(`${width}: ok`)
}
await browser.close()
