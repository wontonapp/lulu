#!/usr/bin/env node
// Synthetic dataset for the R33 latency work: live row counts × scale, with one
// heavy "bench" account that carries the per-user maxima × scale. Throwaway
// instances only. Rows with a 100× live count are about 350k and the history
// triggers fill history_docs/history_fts the same way real writes do.
//
//   node scripts/perf-seed.mjs --api http://127.0.0.1:3381 --db data/atelier.db [--scale 100]
//
// Prints the bench account and its cookie; the data is deterministic except
// ids and timestamps. --reset first removes rows this script created.
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

const LIVE = {
  users: 205,
  tasks: 885,
  messages: 1739,
  rounds: 285,
  bubbles: 340,
  steps: 1698,
  deliverables: 573,
  notifications: 1300,
  taskReads: 57,
  pages: 33,
  projects: 10,
  schedules: 13,
  scheduleRuns: 1135,
  modelUsage: 161,
  memories: 1,
  items: 35,
  pets: 3,
  activities: 3,
}

const args = new Map()
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i], process.argv[i + 1])
const api = (args.get('--api') ?? 'http://127.0.0.1:3381').replace(/\/$/, '')
const dbPath = args.get('--db')
const scale = Number(args.get('--scale') ?? 100)
if (!dbPath) throw new Error('--db is required')
const BENCH = 'perf-bench'
const PASSWORD = `perf-${scale}-pw`

const n = (count) => Math.round(count * scale)
const now = Date.now()
const DAY = 86_400_000
const uuid = () => randomUUID()
const between = (min, max) => min + Math.floor(Math.random() * (max - min + 1))

async function post(path, body) {
  const response = await fetch(`${api}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return response
}

const db = new DatabaseSync(dbPath)
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 60000')

if (args.has('--reset')) {
  db.exec(`DELETE FROM users WHERE username LIKE 'perf-%' OR username = '${BENCH}'`)
  db.exec("DELETE FROM pets; DELETE FROM item_definitions WHERE content_hash LIKE 'hash%'; DELETE FROM credit_accounts")
  console.log('reset: perf rows removed (user cascade takes the rest)')
}

let cookie = ''
let benchId = ''
const register = await post('/api/auth/register', { username: BENCH, password: PASSWORD, displayName: '压测账号' })
if (register.ok) {
  const setCookie = register.headers.getSetCookie?.()[0]
  const body = await register.json()
  benchId = body.user?.id ?? ''
  if (setCookie) cookie = setCookie.split(';')[0]
}
if (benchId === '' || cookie === '') {
  const login = await post('/api/auth/login', { username: BENCH, password: PASSWORD })
  const loginCookie = login.headers.getSetCookie?.()[0]
  if (!login.ok || !loginCookie) throw new Error(`bench login failed: ${login.status} ${await login.text()}`)
  cookie = loginCookie.split(';')[0]
  benchId = (await (await fetch(`${api}/api/auth/me`, { headers: { cookie } })).json()).user?.id ?? ''
}
if (benchId === '') throw new Error('bench account has no id')

/** Inserts `count` rows built by `make(index)`; the builder returns the arg tuple. */
function fill(sql, count, make) {
  const run = db.prepare(sql)
  for (let index = 0; index < count; index += 1) run.run(...make(index))
}

const manifest = JSON.stringify({
  name: '压测角色',
  description: '',
  attributes: {},
  actions: [],
  styleVersion: null,
  model: null,
  aiGenerated: true,
})
const userIds = []
const taskIds = []
const roundIds = []
const scheduleIds = []
const itemIds = []

db.exec('BEGIN')

// People. The bench account exists already; every synthetic user gets an agent
// because the agent is created lazily on first login in production.
fill(
  'INSERT INTO users (id, username, display_name, email, created_at) VALUES (?, ?, ?, ?, ?)',
  n(LIVE.users) - 1,
  (index) => [uuid(), `perf-u${index}`, `压测用户${index}`, `perf-u${index}@perf.invalid`, now - between(0, 90 * DAY)],
)
for (const row of db.prepare("SELECT id FROM users WHERE username LIKE 'perf-%'").all()) userIds.push(row.id)
fill(
  'INSERT INTO agents (user_id, name, persona, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
  userIds.length,
  (index) => [userIds[index], '噜噜', '', now, now],
)

// Designs, credits, pets: enough for the pets/shop pages to be real.
fill(
  `INSERT INTO item_definitions (id, kind, creator_id, operator_id, operator_since, content_hash, manifest, clips, price, listed, created_at)
   VALUES (?, 'character', 'platform', 'platform', ?, ?, ?, '[]', 120, 1, ?)`,
  n(LIVE.items),
  (index) => [uuid(), now, `hash`, manifest, now - between(0, 30 * DAY)],
)
for (const row of db.prepare("SELECT id FROM item_definitions WHERE creator_id = 'platform'").all()) itemIds.push(row.id)
fill(
  "INSERT INTO pets (id, owner_id, character_id, name, via, status, created_at) VALUES (?, ?, ?, ?, 'default', 'active', ?)",
  n(LIVE.pets) + 2,
  (index) => [uuid(), index < 3 ? benchId : userIds[index % userIds.length], itemIds[index % itemIds.length], `噜噜${index}`, now - between(0, 20 * DAY)],
)
fill(
  "INSERT INTO credit_accounts (id, owner, kind, created_at) VALUES (?, ?, 'user', ?)",
  n(LIVE.users) / 10,
  (index) => [uuid(), index === 0 ? benchId : userIds[index % userIds.length], now],
)

// Bench task tree: 16% of all tasks, like the heaviest live account (144 of 885).
const benchTasks = Math.round(n(LIVE.tasks) * 0.16)
fill(
  `INSERT INTO tasks (id, user_id, title, prompt, status, created_at, updated_at, finished_at, kind)
   VALUES (?, ?, ?, ?, 'done', ?, ?, ?, ?)`,
  benchTasks,
  (index) => {
    const at = now - index * 60_000 - between(0, 59_000)
    const kind = index === 0 ? 'main' : index % 3 === 0 ? 'task' : 'side'
    return [index === 0 ? `${benchId}-main` : index === 1 ? `${benchId}-heavy` : index === 2 ? `${benchId}-rounds` : uuid(), benchId, `压测对话 ${index}`, `第 ${index} 个压测任务`, at, at, at + 30_000, kind]
  },
)
for (const row of db.prepare('SELECT id FROM tasks WHERE user_id = ?').all(benchId)) taskIds.push(row.id)

// Everybody else's tasks spread over the synthetic accounts.
fill(
  `INSERT INTO tasks (id, user_id, title, prompt, status, created_at, updated_at, finished_at)
   VALUES (?, ?, ?, ?, 'done', ?, ?, ?)`,
  n(LIVE.tasks) - benchTasks,
  (index) => {
    const at = now - between(0, 90 * DAY)
    return [uuid(), userIds[index % userIds.length], `压测对话 ${index}`, `任务 ${index}`, at, at, at + 30_000]
  },
)
for (const row of db.prepare('SELECT id FROM tasks WHERE user_id != ?').all(benchId)) taskIds.push(row.id)

// Messages: 2.47 per task live. Bench keeps a long tail on its main chat.
fill(
  'INSERT INTO messages (id, task_id, role, text, created_at, seq) VALUES (?, ?, ?, ?, ?, ?)',
  n(LIVE.messages),
  (index) => {
    const task = index < 2000 ? taskIds[1] : index < n(LIVE.messages) * 0.16 ? taskIds[index % benchTasks] : taskIds[index % taskIds.length]
    return [uuid(), task, index % 2 === 0 ? 'user' : 'assistant', `压测消息 ${index}，包含一些普通长度的中文内容。`, now - between(0, 90 * DAY), index]
  },
)

// Rounds, plan steps and bubbles hang off bench tasks; deliverables too.
fill(
  'INSERT INTO rounds (id, task_id, status, started_at, finished_at) VALUES (?, ?, ?, ?, ?)',
  n(LIVE.rounds),
  (index) => {
    const id = uuid()
    const at = now - between(0, 60 * DAY)
    return [id, taskIds[index < 600 ? 2 : index % benchTasks], index % 5 === 0 ? 'failed' : 'done', at, at + 20_000]
  },
)
fill(
  'INSERT INTO deliverables (id, task_id, path, name, size, mime, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  n(LIVE.deliverables),
  (index) => [uuid(), taskIds[index % benchTasks], `deliverables/d${index}.txt`, `交付 ${index}.txt`, 1024, 'text/plain', now - between(0, 30 * DAY)],
)
fill(
  'INSERT INTO pages (id, owner_id, title, current_version, created_at, updated_at) VALUES (?, ?, ?, 2, ?, ?)',
  n(LIVE.pages),
  (index) => [uuid(), index % 10 === 0 ? benchId : userIds[index % userIds.length], `压测网页 ${index}`, now - between(0, 30 * DAY), now],
)
db.exec(`INSERT INTO page_versions (page_id, version, created_at, bytes)
  SELECT id, 1, created_at, 100 FROM pages WHERE id NOT IN (SELECT page_id FROM page_versions)`)

// Notifications: 63% on the bench account (live max is 821 for one user).
fill(
  'INSERT INTO notifications (id, user_id, kind, title, body, read_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  n(LIVE.notifications),
  (index) => {
    const at = now - between(0, 60 * DAY)
    return [uuid(), index < n(LIVE.notifications) * 0.63 ? benchId : userIds[index % userIds.length], 'task_done', `通知 ${index}`, `内容 ${index}`, index % 2 === 0 ? null : at, at]
  },
)

// Read marks, projects/members, schedules, usage rows, memories.
fill(
  'INSERT INTO task_reads (user_id, task_id, read_at) VALUES (?, ?, ?)',
  n(LIVE.taskReads),
  (index) => [benchId, taskIds[index % benchTasks], now - between(0, 10 * DAY)],
)
fill(
  'INSERT INTO projects (id, owner_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
  n(LIVE.projects),
  (index) => [uuid(), index % 2 === 0 ? benchId : userIds[index % userIds.length], `压测项目 ${index}`, now, now],
)
db.exec(`INSERT INTO project_members (project_id, user_id, access, created_at)
  SELECT id, owner_id, 'edit', created_at FROM projects`)
fill(
  'INSERT INTO schedules (id, user_id, title, prompt, cron, timezone, status, next_run_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  n(LIVE.schedules),
  (index) => {
    const id = uuid()
    return [id, index % 4 === 0 ? benchId : userIds[index % userIds.length], `定时 ${index}`, `提醒 ${index}`, '0 9 * * *', 'Asia/Shanghai', 'active', now + DAY, now, now]
  },
)
for (const row of db.prepare('SELECT id FROM schedules').all()) scheduleIds.push(row.id)
fill(
  'INSERT INTO schedule_runs (id, schedule_id, scheduled_for, status, created_at) VALUES (?, ?, ?, ?, ?)',
  n(LIVE.scheduleRuns),
  (index) => [uuid(), scheduleIds[index % scheduleIds.length], now - between(0, 30 * DAY), 'done', now - between(0, 30 * DAY)],
)
fill(
  "INSERT INTO model_usage (id, user_id, scope, purpose, source, input_tokens, output_tokens, created_at) VALUES (?, ?, 'self', 'task', 'platform', ?, ?, ?)",
  n(LIVE.modelUsage),
  (index) => [uuid(), index < n(LIVE.modelUsage) * 0.8 ? benchId : userIds[index % userIds.length], between(500, 5000), between(50, 800), now - between(0, 30 * DAY)],
)
fill(
  'INSERT INTO memories (id, user_id, text, created_at) VALUES (?, ?, ?, ?)',
  n(LIVE.memories) + 20,
  (index) => [uuid(), index < 20 ? benchId : userIds[index % userIds.length], `记忆 ${index}`, now - between(0, 30 * DAY)],
)

db.exec('COMMIT')
db.exec('ANALYZE')

const counts = db
  .prepare(
    `SELECT 'users' AS t, COUNT(*) AS c FROM users UNION ALL
     SELECT 'tasks', COUNT(*) FROM tasks UNION ALL
     SELECT 'messages', COUNT(*) FROM messages UNION ALL
     SELECT 'notifications', COUNT(*) FROM notifications UNION ALL
     SELECT 'history_docs', COUNT(*) FROM history_docs`,
  )
  .all()
console.log(`bench=${BENCH} id=${benchId} cookie=${cookie}`)
console.log(counts.map((row) => `${row.t}: ${row.c}`).join(' '))
console.log(`bench tasks: ${benchTasks}`)
