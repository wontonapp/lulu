// The main chat never pans sideways: long paths in a reply, in a question passed
// on from a friend, on a file card, a page card and a row of follow-up chips all
// and a user's attached file stay inside the list, at every phone width and on
// a desktop; code blocks and tables still scroll on their own. The task page,
// which shares its list with side chats, is held to the same.
// Needs a throwaway API/web pair and its SQLite path: BASE=... DB=... node e2e/chat-no-sideways.mjs
import { chromium } from 'playwright'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes, randomUUID } from 'node:crypto'

const BASE = process.env.BASE
const DB = process.env.DB
if (!BASE || !DB) throw new Error('给 BASE 和 DB')
const file = 'workspace/pages/bouncing_ball_demo/public/assets/ball.html'
const run = `${'/home/agent/workspace/pages/bouncing_ball_demo'.replaceAll('/', '_')}${'x'.repeat(120)}`
const reply = `文件在 /home/agent/${file}，入口 \`/home/agent/${file}\`。\n\n${run}\n\n| 列 | 值 |\n| --- | --- |\n| a | ${'c'.repeat(80)} |\n\n\`\`\`\n${'d'.repeat(160)}\n\`\`\``
const attached = `uploads/${run}.pdf`
const title = `小球弹跳演示 ${run}`

const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
const page = await context.newPage()
const user = `sideways-${Date.now()}`
const registered = await page.request.post(`${BASE}/api/auth/register`, { data: { username: user, password: randomBytes(12).toString('hex'), displayName: '横向' } })
if (!registered.ok()) throw new Error(`register ${registered.status()}`)
const userId = (await registered.json()).user.id
await page.request.get(`${BASE}/api/agent`)
const db = new DatabaseSync(DB)
db.exec('PRAGMA busy_timeout = 5000')
db.exec('PRAGMA foreign_keys = OFF')
const now = Date.now()
db.prepare("INSERT INTO pets (id, owner_id, character_id, name, via, source, status, created_at) VALUES (?,?,?,'小花','default','starter','active',?)").run(randomUUID(), userId, randomUUID(), now)
db.prepare('UPDATE users SET suggest_followups = 1 WHERE id = ?').run(userId)
const task = db.prepare("SELECT id FROM tasks WHERE user_id = ? AND kind = 'main'").get(userId)?.id
if (!task) throw new Error('没有主对话')
const round = randomUUID()
const pageId = randomUUID()
let seq = db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM messages WHERE task_id = ?').get(task).seq
db.prepare("INSERT INTO rounds (id, task_id, status, started_at, finished_at) VALUES (?,?,'done',?,?)").run(round, task, now, now + 1)
const message = db.prepare('INSERT INTO messages (id, round_id, task_id, role, text, attachments, created_at, seq, sender_id) VALUES (?,?,?,?,?,?,?,?,?)')
message.run(round, round, task, 'user', `放在 /home/agent/${file}`, JSON.stringify([attached]), now, ++seq, userId)
message.run(randomUUID(), round, task, 'assistant', reply, '[]', now + 1, ++seq, null)
const bubble = db.prepare('INSERT INTO bubbles (id, round_id, task_id, type, text, file_path, page_id, question_id, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
bubble.run(randomUUID(), round, task, 'text', reply, null, null, null, now + 1)
bubble.run(randomUUID(), round, task, 'owner_ask', `阿澄 在好友私聊问：${run}`, null, null, randomUUID(), now + 2)
bubble.run(randomUUID(), round, task, 'file', file, `${run}.${'y'.repeat(60)}`, null, null, now + 3)
db.prepare('INSERT INTO pages (id, owner_id, task_id, title, current_version, created_at, updated_at, deleted_at) VALUES (?,?,?,?,1,?,?,NULL)').run(pageId, userId, task, title, now, now)
db.prepare('INSERT INTO page_versions (page_id, version, created_at, bytes, manifest_json) VALUES (?,1,?,4200,NULL)').run(pageId, now)
bubble.run(randomUUID(), round, task, 'page', title, null, pageId, null, now + 4)
const chips = ['给小球加上重力和拖尾效果', '把这个页面分享给阿澄看看', '再做一个可以用手指拖动小球的版本', '导出成一张动图'].map((label) => ({ label, prompt: label }))
db.prepare('INSERT INTO round_follow_ups (round_id, task_id, items, created_at) VALUES (?,?,?,?)').run(round, task, JSON.stringify(chips), now)
// A task page: the list side chats use too.
const side = (await (await page.request.post(`${BASE}/api/tasks`, { data: { prompt: '看附件' } })).json()).task.id
const sideSeq = db.prepare('SELECT MAX(seq) AS seq FROM messages WHERE task_id = ?').get(side).seq + 1
message.run(randomUUID(), db.prepare('SELECT id FROM rounds WHERE task_id = ? LIMIT 1').get(side).id, side, 'user', '再看这个', JSON.stringify([attached]), now + 5, sideSeq, userId)
db.close()

for (const [width, height] of [[360, 780], [375, 812], [390, 844], [430, 932], [1440, 900]]) {
  await page.setViewportSize({ width, height })
  await page.goto(`${BASE}/`)
  const list = page.locator('[data-conversation]')
  await list.getByText(chips[0].label).waitFor({ timeout: 20_000 })
  await list.getByText(title).waitFor()
  await list.locator('table').first().waitFor()
  await list.locator('pre').first().waitFor()
  const seen = await list.evaluate((node) => {
    node.scrollLeft = 80
    window.scrollTo(80, 0)
    const edge = node.getBoundingClientRect()
    const row = [...node.querySelectorAll('button')].find((one) => one.textContent?.includes('重力'))?.parentElement
    const out = [...node.querySelectorAll('[data-bubble], button, a, p, span')].filter((one) => {
      if (row?.contains(one) || one.closest('pre, table')) return false
      const box = one.getBoundingClientRect()
      return box.width > 0 && (box.right > edge.right + 1 || box.left < edge.left - 1)
    }).length
    const alone = (pick) => { for (let box = [...node.querySelectorAll(pick)].pop(); box && box !== node; box = box.parentElement) if (box.scrollWidth > box.clientWidth + 1 && getComputedStyle(box).overflowX === 'auto') return true; return false }
    return { table: alone('table'), code: alone('pre'), wide: node.scrollWidth - node.clientWidth, listMoved: node.scrollLeft, pageMoved: window.scrollX, page: document.documentElement.scrollWidth - document.documentElement.clientWidth, out, chipsScroll: row ? row.scrollWidth - row.clientWidth : -1, chipsRight: row ? row.getBoundingClientRect().right - edge.right : 0 }
  })
  if (seen.page > 0 || seen.pageMoved !== 0) throw new Error(`${width}: 页面能横向滚动（多出 ${seen.page}）`)
  if (seen.listMoved !== 0) throw new Error(`${width}: 消息列表能横向拖动`)
  if (seen.out > 0 || seen.wide > 1) throw new Error(`${width}: 有 ${seen.out} 个元素伸出消息列表（内容宽出 ${seen.wide}）`)
  if (width < 500 && (!seen.table || !seen.code)) throw new Error(`${width}: 表格或代码块不能自己横向滚`)
  if (seen.chipsRight > 1) throw new Error(`${width}: 建议药丸那一排伸出列表 ${seen.chipsRight}`)
  if (width < 500 && seen.chipsScroll <= 0) throw new Error(`${width}: 建议药丸那一排应该自己能横向滚`)

  await page.goto(`${BASE}/t/${side}`)
  await page.getByText('.pdf').first().waitFor({ timeout: 20_000 })
  const thread = await page.getByText('.pdf').first().evaluate((chip) => {
    let node = chip.parentElement
    while (node && !(getComputedStyle(node).overflowY === 'auto' && node.clientHeight > 200)) node = node.parentElement
    node.scrollLeft = 80
    const edge = node.getBoundingClientRect()
    const box = chip.getBoundingClientRect()
    return { moved: node.scrollLeft, wide: node.scrollWidth - node.clientWidth, out: box.left < edge.left - 1 || box.right > edge.right + 1, page: document.documentElement.scrollWidth - document.documentElement.clientWidth }
  })
  if (thread.moved !== 0 || thread.wide > 1 || thread.out || thread.page > 0) throw new Error(`${width}: 任务页的消息列表能横向拖，或附件伸出去了（${JSON.stringify(thread)}）`)
  console.log(`${width}: ok`)
}
await browser.close()
