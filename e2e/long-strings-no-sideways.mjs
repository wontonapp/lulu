// Long unbroken strings (a 40-character name, a link in a schedule, a question option, a catalog
// summary, a template title) neither widen the page nor spill out of their box, on a phone and a desktop.
// Needs a throwaway API/web pair and its SQLite path: BASE=... DB=... node e2e/long-strings-no-sideways.mjs
// The question card, the extension catalog and the templates are fed through intercepted API replies;
// the private chat and group memory lists use two real accounts that are friends, plus memories written to the DB.
import { chromium } from 'playwright'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes, randomUUID } from 'node:crypto'
import { asAdmin, long, makeChecks } from './long-strings-lib.mjs'

const BASE = process.env.BASE
const DB = process.env.DB
if (!BASE || !DB) throw new Error('给 BASE 和 DB')
const name = 'W'.repeat(40)
const prompt = long('https://example.com/p/')
const option = long('https://example.com/o/', 150)
const summary = long('https://example.com/s/')
const title = long('T', 79)
const description = long('D', 120)
const slot = long('S', 60)
const statement = long('https://example.com/d/', 150)
const pinnedMemory = long('https://example.com/m/', 150)
const looseMemory = long('https://example.com/l/', 150)

const browser = await chromium.launch()
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
  const page = await context.newPage()
  const registered = await page.request.post(`${BASE}/api/auth/register`, { data: { username: `longs-${Date.now()}`, password: randomBytes(12).toString('hex'), displayName: '长串' } })
  if (!registered.ok()) throw new Error(`register ${registered.status()}`)
  const userId = (await registered.json()).user.id
  await page.request.get(`${BASE}/api/agent`)
  let now, pinnedId, main
  const db = new DatabaseSync(DB)
  db.exec('PRAGMA busy_timeout = 5000')
  try {
    db.exec('PRAGMA foreign_keys = OFF')
    now = Date.now()
    const memory = db.prepare("INSERT INTO memories (id, user_id, text, origin, scope, created_at, updated_at) VALUES (?,?,?,'user_said','about_me',?,?)")
    pinnedId = randomUUID()
    memory.run(pinnedId, userId, pinnedMemory, now, now)
    memory.run(randomUUID(), userId, looseMemory, now + 1, now + 1)
    db.prepare("INSERT INTO pets (id, owner_id, character_id, name, via, source, status, created_at) VALUES (?,?,?,'小花','default','starter','active',?)").run(randomUUID(), userId, randomUUID(), now)
    db.prepare('UPDATE agents SET name = ? WHERE user_id = ?').run(name, userId)
    main = db.prepare("SELECT id FROM tasks WHERE user_id = ? AND kind = 'main'").get(userId)?.id
    if (!main) throw new Error('没有主对话')
    db.prepare("INSERT INTO schedules (id, user_id, title, prompt, cron, timezone, status, once, next_run_at, created_at, updated_at) VALUES (?,?,?,?,?,?,'paused',0,?,?,?)").run(randomUUID(), userId, '每天提醒', prompt, '0 9 * * *', 'Asia/Shanghai', now + 3_600_000, now, now)
  } finally {
    db.close()
  }
  const peerContext = await browser.newContext()
  const peer = await peerContext.request.post(`${BASE}/api/auth/register`, { data: { username: `peer-${Date.now()}`, password: randomBytes(12).toString('hex'), displayName: '小伙伴' } })
  if (!peer.ok()) throw new Error(`register peer ${peer.status()}`)
  const peerApi = peerContext.request
  const peerId = (await peer.json()).user.id
  const sent = await page.request.post(`${BASE}/api/contacts/requests`, { data: { userId: peerId } })
  if (!sent.ok()) throw new Error(`friend request ${sent.status()}`)
  const accepted = await peerApi.post(`${BASE}/api/contacts/requests/${userId}/accept`, { data: {} })
  if (!accepted.ok()) throw new Error(`accept ${accepted.status()}`)
  const dmTask = (await (await page.request.post(`${BASE}/api/contacts/${peerId}/dm`, { data: {} })).json()).taskId
  const group = await (await page.request.post(`${BASE}/api/groups`, { data: { name: '长记忆群', memberIds: [peerId] } })).json()
  for (const taskId of [dmTask, group.taskId]) {
    const pin = await page.request.put(`${BASE}/api/tasks/${taskId}/notes/${pinnedId}`, { data: {} })
    if (!pin.ok()) throw new Error(`pin ${pin.status()}`)
  }

  const event = (seq, kind, payload) => `id: 1:${seq}\ndata: ${JSON.stringify({ seq, ts: new Date(now + seq).toISOString(), kind, payload })}\n\n`
  await page.route(`**/api/tasks/${main}/events*`, (route) =>
    route.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: event(1, 'message.user', { taskId: main, messageId: 'u1', roundId: 'r1', text: '帮我选一个' }) + event(2, 'round.started', { taskId: main, roundId: 'r1' }) + event(3, 'ask.user', { taskId: main, roundId: 'r1', questionId: 'q1', question: '选哪个？', options: [option, '先不选'] }),
    }),
  )
  await page.route('**/api/connect/market*', (route) =>
    route.fulfill({ json: { items: [{ source: 'mcp-official', ref: 'm1', title: '长摘要', subtitle: '', summary, publisher: '', version: null, license: 'MIT' }], nextCursor: null, syncing: false } }),
  )
  await page.route('**/api/templates', (route) =>
    route.fulfill({ json: { templates: [{ id: 't1', title, description, prompt: '做一个', slot, icon: null, builtin: false, public: false, uses: 0, owner: null, createdAt: new Date(now).toISOString() }] } }),
  )

  await page.route(/\/api\/admin\/bounties(\?|$)/, (route) =>
    route.fulfill({ json: { bounties: [{ id: 'b1', title: '找人做个页面', description: '', reward: 50, poster: { id: 'p1', name: '阿澄' }, openedAt: new Date(now).toISOString(), waitingDays: 3, dispute: { id: 'd1', deliveryId: 'dl1', openedBy: { id: 'p1', name: '阿澄', role: 'member' }, statement } }], nextCursor: null } }),
  )

  const problems = []
  const { verify } = makeChecks(problems)

  for (const [width, height] of [[390, 844], [1440, 900]]) {
    await page.setViewportSize({ width, height })
    await page.goto(`${BASE}/`)
    await page.getByRole('button', { name: new RegExp(name.slice(0, 20)) }).first().evaluate((node) => node.click())
    await verify(width, '头像菜单里的名字', page.locator('[role=menu],[role=dialog]').getByText(name))
    await page.keyboard.press('Escape')
    await verify(width, '问卡选项', page.getByRole('button', { name: new RegExp(option.slice(0, 30)) }))
    await page.goto(`${BASE}/scheduled`)
    await verify(width, '定时任务摘要', page.getByText(prompt.slice(0, 30)), null, 2)
    await page.goto(`${BASE}/settings/connect/more`)
    await verify(width, '扩展目录摘要', page.getByText(summary.slice(0, 30)), null, 2)
    await page.goto(`${BASE}/t/new`)
    await verify(width, '模板卡片标题', page.getByText(title.slice(0, 20)), 'button')
    await verify(width, '模板卡片附件槽位', page.getByText(slot.slice(0, 10)), 'button')
    await verify(width, '模板卡片描述', page.getByText(description.slice(0, 20)), 'button', width >= 768 ? 2 : 0)
    await page.goto(`${BASE}/dm/${dmTask}`)
    await page.getByRole('button', { name: /私聊设置/ }).first().evaluate((node) => node.click())
    await verify(width, '私聊里置顶的记忆', page.getByRole('dialog').getByText(pinnedMemory.slice(0, 30)), '[role=dialog]')
    await verify(width, '私聊里没置顶的记忆', page.getByRole('dialog').getByRole('button', { name: new RegExp(looseMemory.slice(0, 30)) }), '[role=dialog]')
    await page.goto(`${BASE}/group/${group.groupId}/settings`)
    await page.getByText('我的噜噜').first().click()
    await verify(width, '群里置顶的记忆', page.getByText(pinnedMemory.slice(0, 30)), 'details')
    await verify(width, '群里没置顶的记忆', page.getByRole('button', { name: new RegExp(looseMemory.slice(0, 30)) }), 'details')
    await asAdmin(DB, userId, async () => {
      await page.goto(`${BASE}/admin/bounties`)
      await verify(width, '悬赏裁定陈述', page.getByText(statement.slice(0, 30)), null, 2)
    })
    console.log(`${width}: checked`)
  }
  if (problems.length) throw new Error(`\n${problems.join('\n')}`)
  console.log('ok')
} finally {
  await browser.close()
}
