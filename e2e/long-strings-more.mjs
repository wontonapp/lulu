// Long unbroken strings in six more places neither widen the page, get cut off sideways, nor push a control out of view,
// at 360, 390 and 1440 wide: the @ list in a group, the history strip of the file panel, the memory page (group title and
// delete confirmation), the bounty pages, the name card dialogs and the quick-reply buttons of the onboarding questions.
// Needs a throwaway API/web pair and its SQLite path: BASE=... DB=... node e2e/long-strings-more.mjs
// Real: two friend accounts, a group, memories, a task row, the profile intro. Intercepted API replies (shapes as in
// apps/web/src/features/**/types.ts and packages/shared): bounties, the file listing and its versions, the main chat's event stream.
import { chromium } from 'playwright'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes, randomUUID } from 'node:crypto'
import { asAdmin, long, makeChecks } from './long-strings-lib.mjs'

const BASE = process.env.BASE
const DB = process.env.DB
if (!BASE || !DB) throw new Error('给 BASE 和 DB')
const myName = 'W'.repeat(40)
const peerName = 'V'.repeat(40)
const peerLulu = 'M'.repeat(40)
const myIntro = long('https://example.com/me/', 120)
const peerIntro = long('https://example.com/peer/', 120)
const fileName = long('report-', 120) + '.txt'
const aboutMemory = long('https://example.com/a/', 150)
const luluMemory = '记着一件事'
const bountyTitle = long('https://example.com/b/', 120)
const deliveryNote = long('https://example.com/n/', 150)
const rejectedReason = long('https://example.com/r/', 150)
const desiredForm = long('https://example.com/f/', 150)
const statementText = long('https://example.com/s/', 150)
const statementText2 = long('https://example.com/t/', 150)
const resolutionNote = long('https://example.com/z/', 150)
const quickItem = long('https://example.com/q/', 150)

const problems = []
const { verify, keepsInside, leftOf } = makeChecks(problems)
const browser = await chromium.launch()
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
  const page = await context.newPage()
  await page.addInitScript(() => localStorage.setItem('atelier.computer-panel', 'open'))
  const register = async (ctx, prefix, displayName) => {
    const username = `${prefix}-${Date.now()}`
    const response = await ctx.post(`${BASE}/api/auth/register`, { data: { username, password: randomBytes(12).toString('hex'), displayName } })
    if (!response.ok()) throw new Error(`register ${prefix} ${response.status()}`)
    return { username, id: (await response.json()).user.id }
  }
  const me = await register(page.request, 'longs-more', myName)
  await page.request.get(`${BASE}/api/agent`)
  const peerContext = await browser.newContext()
  const peer = await register(peerContext.request, 'longs-peer', peerName)
  await peerContext.request.get(`${BASE}/api/agent`)
  for (const [api, intro] of [[page.request, myIntro], [peerContext.request, peerIntro]]) {
    const saved = await api.patch(`${BASE}/api/profile`, { data: { cardIntro: intro } })
    if (!saved.ok()) throw new Error(`profile ${saved.status()}`)
  }
  const sent = await page.request.post(`${BASE}/api/contacts/requests`, { data: { userId: peer.id } })
  if (!sent.ok()) throw new Error(`friend request ${sent.status()}`)
  const accepted = await peerContext.request.post(`${BASE}/api/contacts/requests/${me.id}/accept`, { data: {} })
  if (!accepted.ok()) throw new Error(`accept ${accepted.status()}`)
  const group = await (await page.request.post(`${BASE}/api/groups`, { data: { name: '长名字群', memberIds: [peer.id] } })).json()

  const taskId = randomUUID()
  let now, main
  const db = new DatabaseSync(DB)
  db.exec('PRAGMA busy_timeout = 5000')
  try {
    db.exec('PRAGMA foreign_keys = OFF')
    now = Date.now()
    const memory = db.prepare("INSERT INTO memories (id, user_id, text, origin, scope, created_at, updated_at) VALUES (?,?,?,?,?,?,?)")
    memory.run(randomUUID(), me.id, aboutMemory, 'user_said', 'about_me', now, now)
    memory.run(randomUUID(), me.id, luluMemory, 'auto', 'agent', now, now)
    db.prepare("INSERT INTO pets (id, owner_id, character_id, name, via, source, status, created_at) VALUES (?,?,?,'小花','default','starter','active',?)").run(randomUUID(), me.id, randomUUID(), now)
    db.prepare('UPDATE agents SET name = ? WHERE user_id = ?').run(myName, me.id)
    db.prepare('UPDATE agents SET name = ? WHERE user_id = ?').run(peerLulu, peer.id)
    main = db.prepare("SELECT id FROM tasks WHERE user_id = ? AND kind = 'main'").get(me.id)?.id
    if (!main) throw new Error('没有主对话')
    db.prepare("INSERT INTO tasks (id, user_id, kind, title, prompt, status, created_at, updated_at) VALUES (?,?,'task','整理文件','整理文件','done',?,?)").run(taskId, me.id, now, now)
  } finally {
    db.close()
  }

  const iso = (offset = 0) => new Date(now + offset).toISOString()
  const poster = { id: 'p1', name: '阿澄' }
  const taker = { id: 't1', name: '小林' }
  const summary = { id: 'b1', poster, title: bountyTitle, description: '做一个页面', reward: 50, desiredForm: null, status: 'open', deadlineAt: iso(3 * 86_400_000), autoSettleAt: iso(5 * 86_400_000), takers: 1, deliveries: 1, createdAt: iso(), updatedAt: iso(), settledAt: null }
  const delivery = { id: 'dl1', taker, status: 'submitted', deliveredAt: iso(), itemsCount: 1, note: deliveryNote, items: [] }
  const event = (seq, kind, payload) => `id: 1:${seq}\ndata: ${JSON.stringify({ seq, ts: iso(seq), kind, payload })}\n\n`
  await page.route(`**/api/tasks/${main}/events*`, (route) =>
    route.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body:
        event(1, 'message.user', { taskId: main, messageId: 'u1', roundId: 'r1', text: '你好' }) +
        event(2, 'round.started', { taskId: main, roundId: 'r1' }) +
        event(3, 'message.bubble', { taskId: main, roundId: 'r1', messageId: 'm1', type: 'text', text: '想聊点什么？', card: { kind: 'quick', items: [quickItem, '好', '先不'] } }),
    }),
  )
  await page.route(new RegExp(`/api/tasks/${taskId}/files(\\?|$)`), (route) =>
    route.fulfill({ json: { entries: [{ name: fileName, path: fileName, type: 'file', size: 12, mtime: iso() }] } }),
  )
  await page.route(new RegExp(`/api/tasks/${taskId}/versions$`), (route) =>
    route.fulfill({ json: { versions: [{ n: 1, createdAt: iso(), reason: 'chat' }] } }),
  )
  await page.route(/\/api\/bounties(\?|$)/, (route) => route.fulfill({ json: { bounties: [summary], nextCursor: null } }))
  await page.route(/\/api\/bounties\/b1(\?|$)/, (route) => route.fulfill({ json: { bounty: { ...summary, payouts: [] } } }))
  await page.route(/\/api\/bounties\/b1\/deliveries(\?|$)/, (route) => route.fulfill({ json: { deliveries: [delivery], nextCursor: null } }))
  const disputed = {
    ...summary,
    id: 'b2',
    desiredForm,
    status: 'disputed',
    dispute: { id: 'd2', bountyId: 'b2', deliveryId: 'dl2', openedBy: { ...poster, role: 'poster' }, statements: [{ by: poster, role: 'poster', text: statementText, at: iso() }, { by: taker, role: 'taker', text: statementText2, at: iso() }], status: 'open', openedAt: iso(), resolvedAt: null, resolution: null },
  }
  const rejected = { ...delivery, id: 'dl2', status: 'rejected', rejectedReason }
  await page.route(/\/api\/bounties\/b2(\?|$)/, (route) => route.fulfill({ json: { bounty: { ...disputed, payouts: [] } } }))
  await page.route(/\/api\/bounties\/b2\/deliveries(\?|$)/, (route) => route.fulfill({ json: { deliveries: [rejected], nextCursor: null } }))
  const resolved = {
    ...summary,
    id: 'b3',
    desiredForm,
    status: 'settled',
    dispute: { id: 'd3', bountyId: 'b3', deliveryId: 'dl3', openedBy: { ...poster, role: 'poster' }, statements: [{ by: poster, role: 'poster', text: statementText, at: iso() }, { by: taker, role: 'taker', text: statementText2, at: iso() }], status: 'resolved', openedAt: iso(), resolvedAt: iso(), resolution: { outcome: 'half', note: resolutionNote, by: { id: 'a1', name: '管理员' }, at: iso() } },
  }
  await page.route(/\/api\/bounties\/b3(\?|$)/, (route) => route.fulfill({ json: { bounty: { ...resolved, payouts: [{ to: taker, amount: 25, reason: 'best' }, { to: 'poster', amount: 25, reason: 'refund' }] } } }))
  await page.route(/\/api\/bounties\/b3\/deliveries(\?|$)/, (route) => route.fulfill({ json: { deliveries: [{ ...delivery, id: 'dl3' }], nextCursor: null } }))
  await page.route(/\/api\/admin\/bounties(\?|$)/, (route) =>
    route.fulfill({ json: { bounties: [{ id: 'b1', title: bountyTitle, description: '', reward: 50, poster, openedAt: iso(), waitingDays: 3, dispute: { id: 'd1', deliveryId: 'dl1', openedBy: { ...poster, role: 'poster' }, statement: '说法' } }], nextCursor: null } }),
  )
  await page.route(/\/api\/admin\/bounties\/b1(\?|$)/, (route) =>
    route.fulfill({
      json: {
        bounty: { ...summary, desiredForm, status: 'disputed', payouts: [] },
        dispute: { id: 'd1', bountyId: 'b1', deliveryId: 'dl1', openedBy: { ...poster, role: 'poster' }, statements: [{ by: poster, role: 'poster', text: statementText, at: iso() }, { by: taker, role: 'taker', text: statementText2, at: iso() }], status: 'open', openedAt: iso(), resolvedAt: null, resolution: null },
        delivery: { ...delivery, status: 'rejected', rejectedReason },
      },
    }),
  )

  for (const [width, height] of [[360, 780], [390, 844], [1440, 900]]) {
    const phone = width < 768
    await page.setViewportSize({ width, height })

    await page.goto(`${BASE}/group/${group.groupId}`)
    await page.getByRole('textbox').last().click()
    await page.keyboard.type('@')
    const luluRow = page.getByRole('option').filter({ hasText: myName.slice(0, 20) })
    await verify(width, '群聊 @ 列表里的噜噜名', luluRow.getByText(myName), '[role=listbox]', 0, { ellipsis: true, truncates: phone })
    await page.keyboard.press('Escape')

    await page.goto(`${BASE}/t/${taskId}`)
    if (phone) await page.getByRole('button', { name: '电脑' }).first().evaluate((node) => node.click())
    await page.getByRole('tab', { name: /文件/ }).first().click()
    await page.getByRole('button', { name: new RegExp(fileName.slice(0, 30)) }).first().evaluate((node) => node.click())
    await page.getByRole('button', { name: /历史版本/ }).first().evaluate((node) => node.click())
    // Only the history strip's title has something in front of the file name (the path bar and the tree show the bare name).
    const history = page.getByText(new RegExp(`.+${fileName.slice(0, 30)}`))
    await verify(width, '文件历史版本标题', history, null, 0, { ellipsis: true, truncates: true, scroller: true })
    await keepsInside(width, '文件历史版本的关闭按钮', history.locator('xpath=following-sibling::button'))

    await page.goto(`${BASE}/memory`)
    const heading = page.getByRole('heading', { name: myName.slice(0, 20) })
    await verify(width, '记忆页分组标题', heading, null, 0, { ellipsis: true, truncates: phone, scroller: true })
    await keepsInside(width, '记忆页的清空按钮', heading.locator('xpath=following-sibling::button'))
    await page.locator('li', { hasText: aboutMemory.slice(0, 30) }).getByRole('button', { name: /删/ }).evaluate((node) => node.click())
    await verify(width, '记忆页删除确认里的长记忆', page.getByRole('alertdialog').getByText(aboutMemory.slice(0, 30)), '[role=alertdialog]')
    await page.keyboard.press('Escape')
    await heading.locator('xpath=following-sibling::button').evaluate((node) => node.click())
    await verify(width, '记忆页清空确认里的噜噜名', page.getByRole('alertdialog').getByRole('heading'), '[role=alertdialog]')
    await page.keyboard.press('Escape')

    await page.goto(`${BASE}/bounties`)
    await verify(width, '悬赏列表标题', page.getByText(bountyTitle.slice(0, 30)), null, 2, { scroller: true })
    await page.goto(`${BASE}/bounties/b1`)
    await verify(width, '悬赏详情标题', page.getByRole('heading', { name: new RegExp(bountyTitle.slice(0, 30)) }), null, 0, { scroller: true })
    const note = page.getByText(deliveryNote.slice(0, 30))
    await verify(width, '悬赏详情里的交付说明', note, null, 0, { scroller: true })
    await leftOf(width, '悬赏详情里的交付说明', note, page.locator('a[href*="/deliveries/"] svg').last())
    await page.goto(`${BASE}/bounties/b2`)
    await verify(width, '悬赏详情里想要的成品形式', page.getByText(desiredForm.slice(0, 30)), null, 0, { scroller: true })
    await verify(width, '悬赏详情里介入的说法', page.getByText(statementText.slice(0, 30)), null, 0, { scroller: true })
    await verify(width, '悬赏详情里介入的另一方说法', page.getByText(statementText2.slice(0, 30)), null, 0, { scroller: true })
    await page.goto(`${BASE}/bounties/b3`)
    await verify(width, '悬赏详情里裁定说明', page.getByText(resolutionNote.slice(0, 30)), null, 0, { scroller: true })
    await verify(width, '已裁定悬赏里的成品形式', page.getByText(desiredForm.slice(0, 30)), null, 0, { scroller: true })
    await page.goto(`${BASE}/bounties/b2/deliveries/dl2`)
    await verify(width, '交付预览标题', page.getByRole('heading', { name: new RegExp(bountyTitle.slice(0, 30)) }), null, 0, { scroller: true })
    await verify(width, '交付预览交付说明', page.getByText(deliveryNote.slice(0, 30)), null, 0, { scroller: true })
    await verify(width, '交付预览不合适的理由', page.getByText(rejectedReason.slice(0, 30)), null, 0, { scroller: true })
    await asAdmin(DB, me.id, async () => {
      await page.goto(`${BASE}/admin/bounties`)
      await verify(width, '管理员悬赏列表标题', page.getByText(bountyTitle.slice(0, 30)), null, 2, { scroller: true })
      await page.goto(`${BASE}/admin/bounties/b1`)
      await verify(width, '裁定页想要的成品形式', page.getByText(desiredForm.slice(0, 30)), null, 0, { scroller: true })
      await verify(width, '裁定页双方说法（发布者）', page.getByText(statementText.slice(0, 30)), null, 0, { scroller: true })
      await verify(width, '裁定页双方说法（交付人）', page.getByText(statementText2.slice(0, 30)), null, 0, { scroller: true })
      await verify(width, '裁定页标题', page.getByRole('heading', { name: new RegExp(bountyTitle.slice(0, 30)) }), null, 0, { scroller: true })
      await verify(width, '裁定页交付说明', page.getByText(deliveryNote.slice(0, 30)), null, 0, { scroller: true })
      await verify(width, '裁定页拒绝理由', page.getByText(rejectedReason.slice(0, 30)), null, 0, { scroller: true })
    })

    await page.goto(`${BASE}/contacts`)
    await page.getByRole('button', { name: /名片/ }).first().evaluate((node) => node.click())
    await verify(width, '我的名片里的名字', page.getByRole('dialog').getByText(myName), '[role=dialog]', 0, { wraps: true })
    await verify(width, '我的名片里的简介', page.getByRole('dialog').getByText(myIntro.slice(0, 30)), '[role=dialog]')
    await page.keyboard.press('Escape')
    await page.getByRole('textbox').first().fill(peer.username)
    await page.getByRole('button', { name: new RegExp(peerName.slice(0, 20)) }).first().evaluate((node) => node.click())
    await verify(width, '好友名片里的名字', page.getByRole('dialog').getByText(peerName), '[role=dialog]', 0, { wraps: true })
    await verify(width, '好友名片里的简介', page.getByRole('dialog').getByText(peerIntro.slice(0, 30)), '[role=dialog]')

    await page.goto(`${BASE}/`)
    await verify(width, '引导快捷回复按钮', page.getByRole('button', { name: new RegExp(quickItem.slice(0, 30)) }), ':parent')
    console.log(`${width}: checked`)
  }
  if (problems.length) throw new Error(`\n${problems.join('\n')}`)
  console.log('ok')
} finally {
  await browser.close()
}
