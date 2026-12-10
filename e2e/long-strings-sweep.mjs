// Sweep: the longest names the product accepts, and unbroken strings of every kind (names, group names, web page titles,
// pet and potion names, bounty titles, file names, links), are put into the pages and dialogs people actually open, at 360,
// 390 and 1440 wide. On every one of them:
//   - the page does not scroll sideways;
//   - no text is drawn beyond the box that holds it, whether that box clips it or lets it spill (an ellipsis on a
//     single block line is the one intended way to cut text), and no control is pushed out of its frame or the screen;
//   - nothing inside a dialog or sheet leaves the dialog, and the dialog title never runs under the close button.
// Needs a throwaway API/web pair and its SQLite path: BASE=... DB=... node e2e/long-strings-sweep.mjs
// Real: two accounts with 60-character display names and 40-character user names, who are friends, a DM, a group, memories,
// pets, notifications, web pages and their versions, a project with a file, a chat history in the main conversation.
// Intercepted API replies (shapes as in apps/web/src/features/**/types.ts): bounties, the shop's resale list, another
// user's pets and potions, the file panel's version history and its failures.
// Per page and width one line is printed: "ok" or the number of problems; the problems follow, and any problem ends in a non-zero exit.
import { chromium } from 'playwright'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes, randomUUID } from 'node:crypto'
import { asAdmin, long, makeChecks } from './long-strings-lib.mjs'

const BASE = process.env.BASE
const DB = process.env.DB
if (!BASE || !DB) throw new Error('给 BASE 和 DB')
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null
const SHOTS = process.env.SHOTS ?? null // a directory: a screenshot of every scene that is red or did not load
const PICS = process.env.PICS ?? null // a directory: a screenshot of every scene as <scene>-<width><l|d>-<LABEL>.png, for before/after pairs; SCHEME=dark shoots the dark theme
const SCHEME = process.env.SCHEME === 'dark' ? 'dark' : 'light'

const myName = 'W'.repeat(60)
const peerName = 'V'.repeat(60)
const stamp = Date.now().toString(36)
// 40 characters, the most the API takes, and no hyphen in them: a hyphen is a place the browser may break the line by itself,
// which would hide a box that cannot shrink.
const userName = (prefix) => `${prefix}${stamp}`.padEnd(40, 'w')
const myLulu = 'M'.repeat(40)
const peerLulu = 'N'.repeat(40)
const groupName = 'G'.repeat(40)
const projectName = 'P'.repeat(80)
const fileName = long('report-', 120) + '.txt'
const projectFile = long('plan-', 100) + '.txt'
const pageTitle = long('T', 79)
const petName = 'C'.repeat(40)
const petName2 = 'D'.repeat(40)
const potionName = 'Y'.repeat(40)
const sellerName = 'S'.repeat(60)
const link = `https://example.com/${'a1b2c3d4e5'.repeat(28)}`
const bountyTitle = long('https://example.com/b/', 120)
const deliveryNote = long('https://example.com/n/', 150)
const rejectedReason = long('https://example.com/r/', 150)
const desiredForm = long('https://example.com/f/', 150)
const statementText = long('https://example.com/s/', 150)
const statementText2 = long('https://example.com/t/', 150)
const resolutionNote = long('https://example.com/z/', 150)
const sourceName = long('deliver-', 100) + '.zip'
const sourceTask = long('https://example.com/k/', 120)
const stepTitle = long('https://example.com/step/', 150)
const failure = `Error: ENOENT ${'/a'.repeat(5)}${'/x1y2z3w4v5'.repeat(24)}`

const WIDTHS = (process.env.WIDTHS ? process.env.WIDTHS.split(',').map(Number) : [360, 390, 1440]).map((width) => [width, width < 768 ? 844 : 900])

/**
 * Runs inside the page. Text is checked through its own rectangles against the nearest box that clips it (or the screen),
 * so a box that cuts text silently counts the same as text that spills out. What is allowed to be wider than its box:
 * a single block line that ends in an ellipsis, and the horizontal scrollers listed in `scrollers`.
 */
const SCAN = () => {
  const found = []
  const viewport = document.documentElement.clientWidth
  const add = (message) => found.push(message)
  const name = (node) => `${node.tagName.toLowerCase()}${node.getAttribute('role') ? `[${node.getAttribute('role')}]` : ''}「${(node.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 22)}」`
  const side = document.documentElement.scrollWidth - viewport
  if (side > 0) add(`整页能横向滚（多出 ${side}）`)

  // Scrollers that are meant to pan sideways (or whose content may be wider than the box), each with the reason.
  const scrollers = [
    ['[role=tablist]', '标签栏横滑'],
    ['pre', '代码块横滑，不折行'],
    ['table', '表格横滑，不逐字折行'],
    [':has(> table), .md :has(> pre)', '表格和代码块在自己的横滑框里'],
    ['[class*="xterm"]', '终端组件自己放在屏幕外的度量元素，不是页面内容'],
    ['a[href^="/pets/machines/"]', '扭蛋机卡片里的奖品格排成一行，放不下的有意裁掉，不含用户填的字'],
  ]
  const scroller = (node) => scrollers.find(([selector]) => node.matches?.(selector) || node.closest?.(selector))
  const hidden = (node) => {
    for (let up = node; up && up !== document.body; up = up.parentElement) {
      const style = getComputedStyle(up)
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return true
      if ((style.clip !== 'auto' && style.clip !== '') || (style.clipPath !== 'none' && style.clipPath !== '')) return true
      if (up.getAttribute('aria-hidden') === 'true' && up.matches('[data-radix-focus-guard]')) return true
    }
    return false
  }
  // The nearest ancestor that cuts or scrolls sideways; the screen when there is none.
  const frame = (node) => {
    for (let up = node.parentElement; up && up !== document.documentElement; up = up.parentElement) {
      const style = getComputedStyle(up)
      if (style.overflowX !== 'visible' && up !== document.body) return up
      if (style.position === 'fixed') return null
    }
    return null
  }
  const ellipsis = (node) => {
    const style = getComputedStyle(node)
    return style.textOverflow === 'ellipsis' && style.whiteSpace === 'nowrap' && !style.display.includes('flex') && style.overflowX !== 'visible'
  }
  const box = (node) => {
    const own = node ? node.getBoundingClientRect() : { left: 0, right: viewport }
    return { left: Math.max(0, own.left), right: Math.min(viewport, own.right) }
  }

  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  const seen = new Set()
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    if (!text.textContent?.trim()) continue
    const parent = text.parentElement
    if (!parent || parent.closest('script,style,noscript,svg') || hidden(parent)) continue
    const range = document.createRange()
    range.selectNodeContents(text)
    const rects = [...range.getClientRects()].filter((rect) => rect.width > 0)
    if (rects.length === 0) continue
    const left = Math.min(...rects.map((rect) => rect.left))
    const right = Math.max(...rects.map((rect) => rect.right))
    // Text that sits wholly beside the screen belongs to something parked there (a closed drawer), not to the layout.
    if (right <= 0 || left >= viewport) continue
    // Short fixed content (a step number, a tag, a time, a status) is one line; a neighbour with long text must not squeeze it into two.
    const word = (parent.textContent ?? '').trim()
    if (word.length <= 16 && !/\s/.test(word) && new Set(rects.map((rect) => Math.round(rect.top / 4))).size > 1) add(`固定的短内容被挤成了多行：${name(parent)}`)
    let clip = frame(parent)
    let cut = clip ? box(clip) : { left: 0, right: viewport }
    const screen = { left: 0, right: viewport }
    const ceiling = { left: Math.max(cut.left, screen.left), right: Math.min(cut.right, screen.right) }
    if (right <= ceiling.right + 1 && left >= ceiling.left - 1) continue
    // An ellipsis on the element itself or on the single line around it draws the cut.
    let drawn = false
    for (let up = parent; up && up !== document.body; up = up.parentElement) {
      if (ellipsis(up)) { drawn = true; break }
      if (up === clip) break
    }
    if (drawn) continue
    if (clip && scroller(clip)) continue
    const key = `${name(parent)}`
    if (seen.has(key)) continue
    seen.add(key)
    add(`文字伸出了${clip ? '它的框' : '屏幕'}：${name(parent)}（右 ${Math.round(right - ceiling.right)}，左 ${Math.round(ceiling.left - left)}）`)
  }

  // text-overflow only draws on a block box: an ellipsis declared on a flex or grid container never shows.
  for (const node of document.querySelectorAll('body *')) {
    const style = getComputedStyle(node)
    if (style.textOverflow !== 'ellipsis' || style.overflowX === 'visible' || hidden(node)) continue
    if (/flex|grid/.test(style.display) && node.getBoundingClientRect().width > 0) add(`省略号写在了 flex 容器上，画不出来：${name(node)}`)
  }

  // A control that is pushed out of the box it sits in or off the screen, or squeezed to nothing.
  for (const control of document.querySelectorAll('button, a[href], input, select, textarea, [role=button], [role=tab], [role=option], img')) {
    if (hidden(control) || control.closest('svg')) continue
    const rect = control.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) continue
    if (rect.right <= 0 || rect.left >= viewport) continue
    if (control.matches('input[type=checkbox],input[type=radio],input[type=file]') || control.classList.contains('sr-only')) continue
    const clip = frame(control)
    const cut = box(clip)
    if (clip && scroller(clip)) continue
    if (rect.right > cut.right + 1 || rect.left < cut.left - 1) add(`控件被挤出了${clip ? '它的框' : '屏幕'}：${name(control)}（右 ${Math.round(rect.right - cut.right)}）`)
    else if (rect.width < 6 && !control.matches('img,input')) add(`控件被挤没了：${name(control)}（宽 ${Math.round(rect.width)}）`)
  }

  // A clipped box that holds more than it shows, unless it is a single ellipsis line or a listed scroller.
  for (const node of document.querySelectorAll('body *')) {
    const style = getComputedStyle(node)
    if (style.overflowX === 'visible' || node.scrollWidth <= node.clientWidth + 1) continue
    if (hidden(node) || node.closest('svg') || ellipsis(node) || scroller(node)) continue
    // The terminal component injects its own style sheet into a box off the page; the sheet's text is not page content.
    if (/^\s*\.xterm/.test(node.textContent ?? '')) continue
    if (node.matches('textarea,input,select,html,body') || node.clientWidth === 0) continue
    const rect = node.getBoundingClientRect()
    if (rect.right <= 0 || rect.left >= viewport) continue
    add(`框里的内容比框宽（${node.scrollWidth - node.clientWidth}）：${name(node)}`)
  }

  // Dialogs and sheets: nothing leaves them, and the title keeps clear of the close button.
  for (const dialog of document.querySelectorAll('[role=dialog],[role=alertdialog]')) {
    if (hidden(dialog)) continue
    const frameBox = dialog.getBoundingClientRect()
    if (frameBox.right > viewport + 1 || frameBox.left < -1) add(`弹窗自己伸出了屏幕：${name(dialog)}`)
    for (const node of dialog.querySelectorAll('*')) {
      if (hidden(node) || node.closest('svg') || node.classList.contains('sr-only')) continue
      const rect = node.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) continue
      const inside = frame(node)
      if (inside && dialog.contains(inside) && inside !== dialog) continue
      if (rect.right > frameBox.right + 1 || rect.left < frameBox.left - 1) {
        if (scroller(node)) continue
        add(`弹窗里的东西伸出了弹窗：${name(node)}（右 ${Math.round(rect.right - frameBox.right)}）`)
        break
      }
    }
    const close = dialog.querySelector('[data-slot=dialog-close], [data-slot=sheet-close]')
    if (!close) continue
    const closeBox = close.getBoundingClientRect()
    for (const title of dialog.querySelectorAll('[data-slot=dialog-title],[data-slot=sheet-title],[data-slot=alert-dialog-title],h1,h2')) {
      if (hidden(title)) continue
      const range = document.createRange()
      range.selectNodeContents(title)
      // A clipped title draws only inside its content box (its padding is room it keeps free).
      const titleStyle = getComputedStyle(title)
      const titleOuter = title.getBoundingClientRect()
      const titleBox = { left: titleOuter.left + parseFloat(titleStyle.paddingLeft), right: titleOuter.right - parseFloat(titleStyle.paddingRight) }
      const clipped = titleStyle.overflowX !== 'visible'
      for (const rect of range.getClientRects()) {
        if (rect.width === 0 || (clipped && (rect.left >= titleBox.right || rect.right <= titleBox.left))) continue
        const across = Math.min(clipped ? Math.min(rect.right, titleBox.right) : rect.right, closeBox.right) - Math.max(rect.left, closeBox.left)
        const down = Math.min(rect.bottom, closeBox.bottom) - Math.max(rect.top, closeBox.top)
        if (across > 1 && down > 1) { add(`弹窗标题压在关闭按钮下面：${name(title)}`); break }
      }
    }
  }
  return found
}

const problems = []
const { verify, keepsInside, leftOf } = makeChecks(problems)
const browser = await chromium.launch()
const lines = []
const created = []
let round = null
try {
  const firstWidth = WIDTHS[0][0]
  const context = await browser.newContext({ viewport: { width: firstWidth, height: WIDTHS[0][1] }, serviceWorkers: 'block', colorScheme: SCHEME, ...(PICS ? { deviceScaleFactor: firstWidth < 768 ? 2 : 1, isMobile: firstWidth < 768, hasTouch: firstWidth < 768 } : {}) })
  const page = await context.newPage()
  await page.addInitScript(() => localStorage.setItem('atelier.computer-panel', 'open'))
  await page.addInitScript((choice) => localStorage.setItem('atelier-theme', choice), SCHEME)
  const register = async (ctx, prefix, displayName) => {
    const username = userName(prefix)
    const response = await ctx.post(`${BASE}/api/auth/register`, { data: { username, password: randomBytes(12).toString('hex'), displayName } })
    if (!response.ok()) throw new Error(`register ${prefix} ${response.status()} ${(await response.text()).slice(0, 200)}`)
    created.push(username)
    return { username, id: (await response.json()).user.id }
  }
  const me = await register(page.request, 'longsme', myName)
  await page.request.get(`${BASE}/api/agent`)
  const peerContext = await browser.newContext()
  const peer = await register(peerContext.request, 'longspeer', peerName)
  await peerContext.request.get(`${BASE}/api/agent`)
  const must = async (response, what) => {
    if (!response.ok()) throw new Error(`${what} ${response.status()} ${(await response.text()).slice(0, 200)}`)
    return response
  }
  for (const [api, intro] of [[page.request, long('https://example.com/me/', 120)], [peerContext.request, long('https://example.com/peer/', 120)]]) {
    await must(await api.patch(`${BASE}/api/profile`, { data: { cardIntro: intro } }), 'profile')
  }
  await must(await page.request.post(`${BASE}/api/contacts/requests`, { data: { userId: peer.id } }), 'friend request')
  await must(await peerContext.request.post(`${BASE}/api/contacts/requests/${me.id}/accept`, { data: {} }), 'accept')
  const dm = await (await must(await page.request.post(`${BASE}/api/contacts/${peer.id}/dm`, { data: {} }), 'dm')).json()
  // The peer owns the group: a plain member leaving gets a dialog that names the group.
  const group = await (await must(await peerContext.request.post(`${BASE}/api/groups`, { data: { name: groupName, memberIds: [me.id] } }), 'group')).json()
  await must(await page.request.post(`${BASE}/api/groups/${group.groupId}/join`, { data: {} }), 'me joins')
  for (const [api, text] of [[page.request, `我先说：${link}`], [peerContext.request, `回你：${link}`]]) {
    await must(await api.post(`${BASE}/api/groups/${group.groupId}/messages`, { data: { text } }), 'group message')
  }
  const project = (await (await must(await page.request.post(`${BASE}/api/projects`, { data: { name: projectName } }), 'project')).json()).project ?? null
  const projectId = project?.id
  if (projectId) {
    await must(await page.request.post(`${BASE}/api/projects/${projectId}/files/upload?path=`, { multipart: { file: { name: projectFile, mimeType: 'text/plain', buffer: Buffer.from('hello') } } }), 'project file')
  }

  const taskId = randomUUID()
  const pageId = randomUUID()
  const potionId = randomUUID()
  const petIds = [randomUUID(), randomUUID()]
  let now, main
  const db = new DatabaseSync(DB)
  db.exec('PRAGMA busy_timeout = 5000')
  try {
    db.exec('PRAGMA foreign_keys = OFF')
    now = Date.now()
    const memory = db.prepare("INSERT INTO memories (id, user_id, text, origin, scope, created_at, updated_at) VALUES (?,?,?,?,?,?,?)")
    memory.run(randomUUID(), me.id, long('https://example.com/a/', 150), 'user_said', 'about_me', now, now)
    memory.run(randomUUID(), me.id, long('https://example.com/l/', 150), 'auto', 'agent', now, now)
    const pet = db.prepare("INSERT INTO pets (id, owner_id, character_id, name, via, source, status, created_at) VALUES (?,?,?,?,'default','starter','active',?)")
    // The first starter cat is the one in use; the second was bought, so it can be given, swapped and sold.
    pet.run(petIds[0], me.id, 'calico', petName, now)
    db.prepare("INSERT INTO pets (id, owner_id, character_id, name, via, source, status, created_at) VALUES (?,?,?,?,'buy',NULL,'active',?)").run(petIds[1], me.id, 'cat-white', petName2, now + 1)
    db.prepare('UPDATE agents SET name = ? WHERE user_id = ?').run(myLulu, me.id)
    db.prepare('UPDATE agents SET name = ? WHERE user_id = ?').run(peerLulu, peer.id)
    main = db.prepare("SELECT id FROM tasks WHERE user_id = ? AND kind = 'main'").get(me.id)?.id
    if (!main) throw new Error('没有主对话')
    db.prepare("INSERT INTO tasks (id, user_id, kind, title, prompt, status, created_at, updated_at) VALUES (?,?,'task',?,?,'done',?,?)").run(taskId, me.id, long('https://example.com/task/', 90), '整理文件', now, now)
    db.prepare("INSERT INTO schedules (id, user_id, title, prompt, cron, timezone, status, once, next_run_at, created_at, updated_at) VALUES (?,?,?,?,?,?,'paused',0,?,?,?)").run(randomUUID(), me.id, '每天提醒', link, '0 9 * * *', 'Asia/Shanghai', now + 3_600_000, now, now)
    db.prepare('INSERT INTO notifications (id, user_id, kind, title, body, created_at) VALUES (?,?,?,?,?,?)').run(randomUUID(), me.id, 'system', long('一条带长标题的通知', 90), link, now)
    // A main conversation with a reply that holds a link, a table and a code block, a file card, a page card and a question from a friend.
    round = randomUUID()
    let seq = db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM messages WHERE task_id = ?').get(main).seq
    const reply = `文件在 ${link}，入口 \`${link}\`。\n\n${link}\n\n| 列 | 值 |\n| --- | --- |\n| a | ${'c'.repeat(80)} |\n\n\`\`\`\n${'d'.repeat(160)}\n\`\`\``
    db.prepare("INSERT INTO rounds (id, task_id, status, started_at, finished_at) VALUES (?,?,'done',?,?)").run(round, main, now, now + 1)
    const message = db.prepare('INSERT INTO messages (id, round_id, task_id, role, text, attachments, created_at, seq, sender_id) VALUES (?,?,?,?,?,?,?,?,?)')
    message.run(round, round, main, 'user', `放在 ${link}`, JSON.stringify([`uploads/${long('x', 120)}.pdf`]), now, ++seq, me.id)
    message.run(randomUUID(), round, main, 'assistant', reply, '[]', now + 1, ++seq, null)
    const bubble = db.prepare('INSERT INTO bubbles (id, round_id, task_id, type, text, file_path, page_id, question_id, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
    bubble.run(randomUUID(), round, main, 'text', reply, null, null, null, now + 1)
    bubble.run(randomUUID(), round, main, 'owner_ask', `阿澄 在好友私聊问：${link}`, null, null, randomUUID(), now + 2)
    bubble.run(randomUUID(), round, main, 'file', 'workspace/a.txt', fileName, null, null, now + 3)
    db.prepare('INSERT INTO pages (id, owner_id, task_id, title, current_version, created_at, updated_at, deleted_at) VALUES (?,?,?,?,1,?,?,NULL)').run(pageId, me.id, main, pageTitle, now, now)
    db.prepare('INSERT INTO page_versions (page_id, version, created_at, bytes, manifest_json) VALUES (?,1,?,4200,NULL)').run(pageId, now)
    bubble.run(randomUUID(), round, main, 'page', pageTitle, null, pageId, null, now + 4)
  } finally {
    db.close()
  }

  const iso = (offset = 0) => new Date(now + offset).toISOString()
  const poster = { id: me.id, name: myName }
  const taker = { id: peer.id, name: peerName }
  const summary = { id: 'b1', poster, title: bountyTitle, description: '做一个页面', reward: 50, desiredForm: null, status: 'open', deadlineAt: iso(3 * 86_400_000), autoSettleAt: iso(5 * 86_400_000), takers: 1, deliveries: 1, createdAt: iso(), updatedAt: iso(), settledAt: null }
  const delivery = { id: 'dl1', taker, status: 'submitted', deliveredAt: iso(), itemsCount: 1, note: deliveryNote, items: [] }
  const dispute = (id, status, statements, resolution) => ({ id, bountyId: id, deliveryId: 'dl1', openedBy: { ...poster, role: 'poster' }, statements, status, openedAt: iso(), resolvedAt: resolution ? iso() : null, resolution })
  const said = [{ by: poster, role: 'poster', text: statementText, at: iso() }, { by: taker, role: 'taker', text: statementText2, at: iso() }]
  const taken = { ...summary, my: { taken: true, workedTaskId: null, delivered: false } }
  const bounties = {
    b1: { ...taken, desiredForm },
    b2: { ...summary, id: 'b2', desiredForm, status: 'disputed', dispute: dispute('d2', 'open', said, null) },
    b3: { ...summary, id: 'b3', desiredForm, status: 'settled', dispute: dispute('d3', 'resolved', said, { outcome: 'half', note: resolutionNote, by: { id: 'a1', name: '管理员' }, at: iso() }) },
    b4: { ...taken, id: 'b4', poster: taker },
  }
  const payouts = [{ to: taker, amount: 25, reason: 'best' }, { to: 'poster', amount: 25, reason: 'refund' }, { to: { id: 'x', name: sellerName }, amount: 5, reason: 'participation' }]
  const rejected = { ...delivery, status: 'rejected', rejectedReason }
  const event = (seq, kind, payload) => `id: 1:${seq}\ndata: ${JSON.stringify({ seq, ts: iso(seq), kind, payload })}\n\n`
  await page.route(/\/api\/bounties(\?|$)/, (route) => route.fulfill({ json: { bounties: Object.values(bounties), nextCursor: null } }))
  for (const [id, row] of Object.entries(bounties)) {
    await page.route(new RegExp(`/api/bounties/${id}(\\?|$)`), (route) => route.fulfill({ json: { bounty: { ...row, payouts: id === 'b3' ? payouts : [] } } }))
    await page.route(new RegExp(`/api/bounties/${id}/deliveries(\\?|$)`), (route) => route.fulfill({ json: { deliveries: [id === 'b2' || id === 'b3' ? rejected : delivery], nextCursor: null } }))
    await page.route(new RegExp(`/api/bounties/${id}/sources(\\?|$)`), (route) => route.fulfill({ json: { sources: [{ kind: 'file', ref: 'f1', name: sourceName, mime: 'application/zip', bytes: 1200, createdAt: iso(), group: 'other_tasks', taskId: 't9', taskTitle: sourceTask }, { kind: 'file', ref: 'f2', name: '短.txt', mime: 'text/plain', bytes: 12, createdAt: iso(), group: 'task' }], nextCursor: null } }))
  }
  await page.route(new RegExp('/api/bounties/b1/deliveries/dl1/preview(\\?|$)'), (route) => route.fulfill({ json: { items: [] } }))
  await page.route(/\/api\/admin\/bounties(\?|$)/, (route) =>
    route.fulfill({ json: { bounties: [{ id: 'b2', title: bountyTitle, description: '', reward: 50, poster, openedAt: iso(), waitingDays: 3, dispute: { id: 'd2', deliveryId: 'dl1', openedBy: { ...poster, role: 'poster' }, statement: statementText } }], nextCursor: null } }),
  )
  await page.route(/\/api\/admin\/bounties\/b2(\?|$)/, (route) => route.fulfill({ json: { bounty: { ...bounties.b2, payouts: [] }, dispute: bounties.b2.dispute, delivery: rejected } }))
  await page.route(/\/api\/mint\/resale(\?|$)/, (route) =>
    route.fulfill({ json: { listings: [{ id: 'r1', kind: 'pet', price: 12, mine: false, seller: sellerName, asset: { id: 'a1', name: petName } }, { id: 'r2', kind: 'potion', price: 8, mine: false, seller: sellerName, asset: { id: 'a2', transform: { name: potionName, portrait: null } } }, { id: 'r3', kind: 'pet', price: 5, mine: true, seller: myName, asset: { id: petIds[0], name: petName } }] } }),
  )
  await page.route(/\/api\/mint\/potions(\?|$)/, (route) =>
    route.fulfill({ json: { potions: [{ id: potionId, transformId: 't1', holderId: me.id, via: 'default', source: null, status: 'unused', usedOnPet: null, usedAt: null, createdAt: iso(), generation: null, transform: { id: 't1', name: potionName, portrait: '', clips: [] } }] } }),
  )
  await page.route(/\/api\/mint\/users\/[^/]+\/assets(\?|$)/, (route) =>
    route.fulfill({ json: { user: { displayName: peerName }, pets: [{ id: 'ap1', name: petName, portrait: null, transferable: true, reason: null }, { id: 'ap2', name: petName2, portrait: null, transferable: false, reason: long('不能换的原因', 90) }], potions: [] } }),
  )
  await page.route(/\/api\/mint\/trades(\?|$)/, (route) =>
    route.fulfill({ json: { trades: [{ id: 'tr1', incoming: true, other: peerName, otherUsername: peer.username, give: { kind: 'pet', name: petName, portrait: null }, want: { kind: 'pet', name: petName2, portrait: null }, status: 'open', decidedAt: null, createdAt: iso() }, { id: 'tr2', incoming: false, other: peerName, otherUsername: peer.username, give: { kind: 'pet', name: petName2, portrait: null }, want: { kind: 'pet', name: petName, portrait: null }, status: 'accepted', decidedAt: iso(), createdAt: iso() }] } }),
  )
  await page.route(new RegExp(`/api/tasks/${taskId}/files(\\?|$)`), (route) => route.fulfill({ json: { entries: [{ name: fileName, path: fileName, type: 'file', size: 12, mtime: iso() }, { name: 'data.csv', path: 'data.csv', type: 'file', size: 240, mtime: iso() }] } }))
  // Many columns with one-character values: the table is squeezed to its narrowest, and a header that may break anywhere turns into a column of single letters.
  const columns = Array.from({ length: 12 }, (_, i) => `created_at_${i + 1}`)
  await page.route(new RegExp(`/api/tasks/${taskId}/files/content\\?path=data.csv`), (route) =>
    route.fulfill({ json: { kind: 'text', text: `${columns.join(',')}\n${columns.map(() => '1').join(',')}\n`, name: 'data.csv', mime: 'text/csv', size: 240, truncated: false } }),
  )
  // The task's event stream: a plan of twelve steps, the tenth one started with a long title (a two-digit step number next to a long title).
  const planSteps = Array.from({ length: 12 }, (_, i) => ({ id: `s${i + 1}`, title: `step ${i + 1}`, status: i < 9 ? 'done' : 'pending' }))
  await page.route(new RegExp(`/api/tasks/${taskId}/events`), (route) =>
    route.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' },
      body: event(1, 'plan.updated', { taskId, steps: planSteps }) + event(2, 'step.started', { taskId, stepId: 's10', title: stepTitle }),
    }),
  )
  await page.route(new RegExp(`/api/tasks/${taskId}/versions$`), (route) => route.fulfill({ json: { versions: [{ n: 1, createdAt: iso(), reason: 'chat' }] } }))
  await page.route(new RegExp(`/api/tasks/${taskId}/versions/1/files/content`), (route) => route.fulfill({ status: 500, json: { error: { code: 'internal', message: failure } } }))

  const phoneOnly = (width) => width < 768
  // Each scene: a name, how to get there, and extra checks that need to know what is on the page.
  const scenes = [
    { name: '主对话', go: '/', wait: () => page.locator('[data-conversation]').getByText(pageTitle.slice(0, 20)).first().waitFor({ timeout: 20_000 }) },
    { name: '消息列表', go: '/messages', wait: () => page.getByText(groupName.slice(0, 20)).first().waitFor({ timeout: 20_000 }) },
    { name: '通讯录', go: '/contacts', wait: () => page.getByText(peerName.slice(0, 20)).first().waitFor({ timeout: 20_000 }) },
    { name: '群聊', go: `/group/${group.groupId}`, wait: () => page.getByText(link.slice(0, 30)).first().waitFor({ timeout: 20_000 }) },
    {
      name: '群聊里的@列表',
      go: `/group/${group.groupId}`,
      run: async (width) => {
        await page.getByRole('textbox').last().click()
        await page.keyboard.type('@')
        const row = page.getByRole('option').filter({ hasText: myLulu.slice(0, 20) })
        await verify(width, '群聊 @ 列表里的噜噜名', row.getByText(myLulu), '[role=listbox]', 0, { ellipsis: true, truncates: phoneOnly(width) })
        await row.first().click()
        await page.getByRole('textbox').last().pressSequentially(' ')
        await page.getByRole('textbox').last().evaluate((node) => { const chip = node.querySelector('[data-token]'); if (chip) chip.scrollIntoView() })
        const chip = page.locator('[data-token]').first()
        await keepsInside(width, '群聊输入框里的@提及块', chip, '[contenteditable=true]')
      },
      // The draft survives a reload; the next scenes start from an empty box.
      after: async () => {
        await page.getByRole('textbox').last().click()
        await page.keyboard.press('ControlOrMeta+a')
        await page.keyboard.press('Backspace')
      },
    },
    { name: '群设置', go: `/group/${group.groupId}/settings`, wait: () => page.getByText(peerName.slice(0, 20)).first().waitFor({ timeout: 20_000 }) },
    {
      name: '群设置·退群确认',
      go: `/group/${group.groupId}/settings`,
      run: async () => {
        await page.getByRole('button', { name: /退出群聊|退群|退出/ }).first().click()
        await page.getByRole('dialog').getByText(groupName.slice(0, 20)).first().waitFor({ timeout: 10_000 })
      },
    },
    { name: '私聊', go: `/dm/${dm.taskId}`, wait: () => page.getByText(peerName.slice(0, 20)).first().waitFor({ timeout: 20_000 }) },
    {
      name: '私聊设置',
      go: `/dm/${dm.taskId}`,
      run: async () => {
        await page.getByRole('button', { name: /私聊设置/ }).first().evaluate((node) => node.click())
        await page.getByRole('dialog').first().waitFor({ timeout: 10_000 })
      },
    },
    {
      name: '我的名片',
      go: '/contacts',
      run: async (width) => {
        await page.getByRole('button', { name: /名片/ }).first().evaluate((node) => node.click())
        await verify(width, '我的名片里的名字', page.getByRole('dialog').getByText(myName), '[role=dialog]', 0, { wraps: true })
        await verify(width, '我的名片里的用户名', page.getByRole('dialog').getByText(`@${me.username}`), '[role=dialog]', 0, { wraps: true })
      },
    },
    {
      name: '好友名片',
      go: '/contacts',
      run: async (width) => {
        await page.getByRole('textbox').first().fill(peer.username)
        await page.getByRole('button', { name: new RegExp(peerName.slice(0, 20)) }).first().evaluate((node) => node.click())
        await verify(width, '好友名片里的名字', page.getByRole('dialog').getByText(peerName), '[role=dialog]', 0, { wraps: true })
        await verify(width, '好友名片里的用户名', page.getByRole('dialog').getByText(`@${peer.username}`), '[role=dialog]', 0, { wraps: true })
      },
    },
    { name: '我的', go: '/me', wait: () => page.getByText(myLulu.slice(0, 20)).first().waitFor({ timeout: 20_000 }) },
    { name: '设置', go: '/settings', wait: () => page.getByRole('link').first().waitFor({ timeout: 20_000 }) },
    { name: '噜噜页', go: '/lulu', wait: () => page.getByText(myLulu.slice(0, 20)).first().waitFor({ timeout: 20_000 }) },
    { name: '设置·个人资料', go: '/settings/profile', wait: () => page.getByRole('textbox').first().waitFor({ timeout: 20_000 }) },
    { name: '记忆页', go: '/memory', wait: () => page.getByText(long('https://example.com/a/', 150).slice(0, 30)).first().waitFor({ timeout: 20_000 }) },
    { name: '我的噜噜', go: '/pets', wait: () => page.getByText(petName.slice(0, 20)).first().waitFor({ timeout: 20_000 }) },
    {
      name: '我的噜噜·送',
      go: '/pets',
      run: async () => {
        await page.locator('a', { hasText: petName2 }).getByRole('button', { name: /送/ }).first().evaluate((node) => node.click())
        await page.getByRole('dialog').getByText(petName2.slice(0, 20)).first().waitFor({ timeout: 10_000 })
      },
    },
    {
      name: '我的噜噜·交换',
      go: '/pets',
      run: async () => {
        await page.locator('a', { hasText: petName2 }).getByRole('button', { name: /交换/ }).first().evaluate((node) => node.click())
        await page.getByRole('dialog').getByRole('textbox').first().fill(peer.username)
        await page.getByRole('dialog').getByText(`${peerName} 的东西`).first().waitFor({ timeout: 10_000 })
      },
    },
    {
      name: '我的噜噜·卖',
      go: '/pets',
      run: async () => {
        await page.locator('a', { hasText: petName2 }).getByRole('button', { name: /卖/ }).first().evaluate((node) => node.click())
        await page.getByRole('dialog').getByText(petName2.slice(0, 20)).first().waitFor({ timeout: 10_000 })
      },
    },
    {
      name: '商店',
      go: '/pets/shop',
      run: async () => {
        const seller = page.getByText(sellerName.slice(0, 20)).first()
        await seller.waitFor({ timeout: 20_000 })
        await seller.scrollIntoViewIfNeeded()
      },
    },
    { name: '宠物详情', go: `/pets/${petIds[1]}`, wait: () => page.getByText(potionName.slice(0, 20)).first().waitFor({ timeout: 20_000 }) },
    {
      name: '宠物详情·喝药水',
      go: `/pets/${petIds[1]}`,
      run: async () => {
        await page.getByRole('button', { name: /喝药水/ }).first().evaluate((node) => node.click())
        await page.getByRole('dialog').getByText(petName2.slice(0, 20)).first().waitFor({ timeout: 10_000 })
      },
    },
    { name: '我的噜噜·药水', go: '/pets?tab=potions', wait: () => page.getByText(potionName.slice(0, 20)).first().waitFor({ timeout: 20_000 }) },
    {
      name: '我的噜噜·药水·送',
      go: '/pets?tab=potions',
      run: async () => {
        await page.getByRole('button', { name: /^送/ }).first().evaluate((node) => node.click())
        await page.getByRole('dialog').getByText(potionName.slice(0, 20)).first().waitFor({ timeout: 10_000 })
      },
    },
    {
      name: '我的噜噜·药水·喝',
      go: '/pets?tab=potions',
      run: async () => {
        await page.getByRole('button', { name: /喝药水/ }).first().evaluate((node) => node.click())
        await page.getByRole('dialog').getByText(potionName.slice(0, 20)).first().waitFor({ timeout: 10_000 })
      },
    },
    { name: '交换页', go: '/pets/transfers', wait: () => page.getByText(peerName.slice(0, 20)).first().waitFor({ timeout: 20_000 }) },
    { name: '悬赏列表', go: '/bounties', wait: () => page.getByText(bountyTitle.slice(0, 30)).first().waitFor({ timeout: 20_000 }) },
    { name: '悬赏详情', go: '/bounties/b1', wait: () => page.getByText(deliveryNote.slice(0, 30)).first().waitFor({ timeout: 20_000 }) },
    { name: '悬赏详情·介入', go: '/bounties/b2', wait: () => page.getByText(statementText.slice(0, 30)).first().waitFor({ timeout: 20_000 }) },
    {
      name: '悬赏详情·已裁定',
      go: '/bounties/b3',
      run: async (width) => {
        await page.getByText(resolutionNote.slice(0, 30)).first().waitFor({ timeout: 20_000 })
        const row = page.locator('li', { hasText: '参与奖' })
        await verify(width, '已裁定里的领奖人名', row.getByText(sellerName.slice(0, 20)), null, 0, { scroller: true })
        await row.getByText(/5 点/).last().scrollIntoViewIfNeeded()
        await keepsInside(width, '已裁定里的金额', row.getByText(/5 点/).last())
      },
    },
    { name: '交付页', go: '/bounties/b4/deliver', wait: () => page.getByText(sourceName.slice(0, 20)).first().waitFor({ timeout: 20_000 }) },
    { name: '交付预览', go: '/bounties/b2/deliveries/dl1', wait: () => page.getByText(rejectedReason.slice(0, 30)).first().waitFor({ timeout: 20_000 }) },
    { name: '申请介入页', go: '/bounties/b1/dispute?delivery=dl1', wait: () => page.getByText(peerName.slice(0, 20)).first().waitFor({ timeout: 20_000 }) },
    { name: '介入页', go: '/bounties/b2/dispute', wait: () => page.getByText(statementText.slice(0, 30)).first().waitFor({ timeout: 20_000 }), admin: false },
    { name: '悬赏后台·列表', go: '/admin/bounties', admin: true, wait: () => page.getByText(bountyTitle.slice(0, 30)).first().waitFor({ timeout: 20_000 }) },
    { name: '悬赏后台·详情', go: '/admin/bounties/b2', admin: true, wait: () => page.getByText(statementText.slice(0, 30)).first().waitFor({ timeout: 20_000 }) },
    {
      name: '文件面板',
      go: `/t/${taskId}`,
      run: async (width) => {
        if (phoneOnly(width)) await page.getByRole('button', { name: '电脑' }).first().evaluate((node) => node.click())
        await page.getByRole('tab', { name: /文件/ }).first().click()
        await page.getByRole('button', { name: new RegExp(fileName.slice(0, 30)) }).first().evaluate((node) => node.click())
        await page.getByRole('button', { name: /历史版本/ }).first().evaluate((node) => node.click())
        const history = page.getByText(new RegExp(`.+${fileName.slice(0, 30)}`))
        await verify(width, '文件历史版本标题', history, null, 0, { ellipsis: true, truncates: true, scroller: true })
        await keepsInside(width, '文件历史版本的关闭按钮', history.locator('xpath=following-sibling::button'))
        await page.getByRole('button', { name: '查看' }).first().evaluate((node) => node.click())
        const bar = page.getByText(failure.slice(0, 30))
        await verify(width, '文件面板的错误条', bar, null, 0, { scroller: true })
        await keepsInside(width, '文件面板错误条的关闭按钮', page.getByRole('button', { name: '关闭错误' }))
      },
    },
    {
      name: '步骤序号',
      go: `/t/${taskId}`,
      run: async () => {
        await page.getByText(/过程/).first().click()
        await page.getByText(stepTitle.slice(0, 30)).first().waitFor({ timeout: 20_000 })
      },
    },
    {
      name: '文件面板·表格预览',
      go: `/t/${taskId}`,
      run: async (width) => {
        if (phoneOnly(width)) await page.getByRole('button', { name: '电脑' }).first().evaluate((node) => node.click())
        await page.getByRole('tab', { name: /文件/ }).first().click()
        await page.getByRole('button', { name: /data\.csv/ }).first().evaluate((node) => node.click())
        await page.getByRole('columnheader', { name: 'created_at_1', exact: true }).waitFor({ timeout: 10_000 })
      },
    },
    { name: '项目列表', go: '/projects', wait: () => page.getByText(projectName.slice(0, 30)).first().waitFor({ timeout: 20_000 }) },
    ...(projectId ? [{
      name: '项目页',
      go: `/projects/${projectId}`,
      run: async () => {
        await page.getByText(projectFile.slice(0, 30)).first().click()
        await page.getByRole('dialog').first().waitFor({ timeout: 10_000 })
      },
    }] : []),
    { name: '网页库', go: '/pages', wait: () => page.getByText(pageTitle.slice(0, 20)).first().waitFor({ timeout: 20_000 }) },
    { name: '网页详情', go: `/pages/${pageId}`, wait: () => page.getByText(pageTitle.slice(0, 20)).first().waitFor({ timeout: 20_000 }) },
    {
      name: '网页分享',
      go: `/pages/${pageId}`,
      run: async () => {
        await page.getByRole('button', { name: /分享/ }).first().evaluate((node) => node.click())
        await page.getByRole('dialog').getByText(pageTitle.slice(0, 20)).first().waitFor({ timeout: 10_000 })
      },
    },
    { name: '通知', go: '/notifications', wait: () => page.getByText(link.slice(0, 40)).first().waitFor({ timeout: 20_000 }) },
    { name: '定时', go: '/scheduled', wait: () => page.getByText(link.slice(0, 30)).first().waitFor({ timeout: 20_000 }) },
  ]

  for (const [width, height] of WIDTHS) {
    await page.setViewportSize({ width, height })
    for (const scene of scenes) {
      if (ONLY && !ONLY.test(scene.name)) continue
      const before = problems.length
      const label = `${width} ${scene.name}`
      const run = async () => {
        await page.goto(`${BASE}${scene.go}`)
        if (scene.wait) await scene.wait()
        if (scene.run) await scene.run(width)
        await page.waitForTimeout(700)
        for (const message of await page.evaluate(SCAN)) problems.push(`${label}: ${message}`)
        // The picture is taken while the scene is still as the scan saw it.
        if (PICS) await page.screenshot({ path: `${PICS}/${scene.name.replaceAll('·', '-')}-${width}${SCHEME[0]}-${process.env.LABEL ?? 'after'}.png` }).catch(() => undefined)
        if (scene.after) await scene.after().catch(() => undefined)
      }
      try {
        if (scene.admin) await asAdmin(DB, me.id, run)
        else await run()
      } catch (error) {
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/fail-${width}-${scene.name}.png` }).catch(() => undefined)
        problems.push(`${label}: 页面没走通（${String(error.message).split('\n')[0].slice(0, 160)}）`)
        if (PICS) await page.screenshot({ path: `${PICS}/${scene.name.replaceAll('·', '-')}-${width}${SCHEME[0]}-${process.env.LABEL ?? 'after'}.png` }).catch(() => undefined)
      }
      if (SHOTS && (width !== 1440 || problems.length > before)) await page.screenshot({ path: `${SHOTS}/${width}-${scene.name}.png` }).catch(() => undefined)
      lines.push(`${label}: ${problems.length === before ? 'ok' : `红 ${problems.length - before}`}`)
      console.log(lines.at(-1))
      for (const one of problems.slice(before)) console.log(`    ${one}`)
      await page.keyboard.press('Escape').catch(() => undefined)
    }
  }
  if (problems.length) throw new Error(`${problems.length} 个问题`)
  console.log('ok')
} finally {
  await browser.close().catch(() => undefined)
  // What this run wrote straight into the shared database goes again, so no scheduler or other page ever meets it.
  const db = new DatabaseSync(DB)
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    const owners = `(SELECT id FROM users WHERE username IN (${created.map(() => '?').join(',') || "''"}))`
    const wipe = (table, column) => db.prepare(`DELETE FROM ${table} WHERE ${column} IN ${owners}`).run(...created)
    for (const [table, column] of [['memories', 'user_id'], ['notifications', 'user_id'], ['schedules', 'user_id'], ['pets', 'owner_id']]) wipe(table, column)
    db.prepare(`DELETE FROM page_shares WHERE page_id IN (SELECT id FROM pages WHERE owner_id IN ${owners})`).run(...created)
    db.prepare(`DELETE FROM page_versions WHERE page_id IN (SELECT id FROM pages WHERE owner_id IN ${owners})`).run(...created)
    wipe('pages', 'owner_id')
    if (round) for (const table of ['bubbles', 'messages']) db.prepare(`DELETE FROM ${table} WHERE round_id = ?`).run(round)
    if (round) db.prepare('DELETE FROM rounds WHERE id = ?').run(round)
    db.prepare(`DELETE FROM tasks WHERE kind = 'task' AND user_id IN ${owners}`).run(...created)
  } finally {
    db.close()
  }
}
