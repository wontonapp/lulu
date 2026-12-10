#!/usr/bin/env node
// R81 memory bench against a temporary instance. Seeds a 5000-row store from
// the 30-question fixture, asks through the real API, and reports recall and
// the memory characters per request. Run after the instance is up and the
// fixture facts are in place; numbers only go to the result file.
//
//   node e2e/memory-bench.mjs --base http://127.0.0.1:<port> --db <instance>/data/atelier.db --user demo-li --seed --ask --out result.jsonl
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`)
  return at >= 0 && process.argv[at + 1] !== undefined ? process.argv[at + 1] : fallback
}
const base = arg('base', process.env.E2E_BASE ?? '').replace(/\/$/, '')
const db = arg('db', '')
const user = arg('user', 'demo-li')
const out = arg('out', '')
const has = (name) => process.argv.includes(`--${name}`)
if (!base) throw new Error('need --base')

const sql = (query) => execFileSync('sqlite3', [db, query], { encoding: 'utf8' }).trim()
const fixture = JSON.parse(await readFile(path.resolve(import.meta.dirname, 'fixtures/memory-questions.json'), 'utf8'))
const facts = fixture.flatMap((item) => (item.fact === null ? [] : [item.fact]))

async function login() {
  const rows = (await readFile(path.resolve(import.meta.dirname, '..', 'secrets', 'accounts.txt'), 'utf8')).split('\n').filter((line) => line && !line.startsWith('#'))
  const row = rows.map((line) => line.split('\t')).find((parts) => parts[0] === user)
  if (!row) throw new Error(`account ${user} missing`)
  const response = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: row[0], password: row[2] }) })
  if (!response.ok) throw new Error(`login failed: ${response.status}`)
  return response.headers.getSetCookie()[0].split(';')[0]
}

async function request(cookie, route, options = {}) {
  const response = await fetch(base + route, {
    ...options,
    headers: { cookie, ...(options.body === undefined ? {} : { 'content-type': 'application/json' }), ...options.headers },
    signal: AbortSignal.timeout(options.timeoutMs ?? 120_000),
  })
  const text = await response.text()
  let body = null
  try { body = text ? JSON.parse(text) : null } catch { body = text }
  if (!response.ok) throw new Error(`${options.method ?? 'GET'} ${route} -> ${response.status} ${text.slice(0, 300)}`)
  return body
}

if (has('seed')) {
  const userId = sql(`SELECT id FROM users WHERE username = '${user}'`)
  if (!userId) throw new Error('user row missing')
  const lines = [`BEGIN; DELETE FROM memories WHERE user_id = '${userId}';`]
  for (let index = 0; index < 4_970; index += 1) {
    const text = `${facts[index % facts.length].slice(2, 6)} 备注 ${index}`
    lines.push(`INSERT INTO memories (id, user_id, text, origin, scope, created_at, updated_at) VALUES ('${user}-n-${index}', '${userId}', '${text}', 'auto', 'about_me', ${Date.now() - 2000 - index}, ${Date.now() - 2000 - index});`)
  }
  fixture.forEach((item, index) => {
    if (item.fact === null) return
    lines.push(`INSERT INTO memories (id, user_id, text, origin, scope, created_at, updated_at) VALUES ('${user}-q-${index}', '${userId}', '${item.fact.replace(/'/g, "''")}', ${index % 2 === 0 ? "'auto'" : "'user_said'"}, 'about_me', ${Date.now() - index}, ${Date.now() - index});`)
  })
  lines.push('COMMIT;')
  execFileSync('sqlite3', [db], { input: lines.join('\n') })
  console.log(`seeded ${sql(`SELECT COUNT(*) FROM memories WHERE id LIKE '${user}-q-%' OR id LIKE '${user}-n-%'`)} rows`)
}

if (has('ask')) {
  const cookie = await login()
  const overview = await request(cookie, '/api/agent')
  const taskId = overview.mainChatId ?? overview.agent?.mainChatId
  const results = []
  for (const [index, item] of fixture.entries()) {
    await request(cookie, `/api/tasks/${taskId}/messages`, { method: 'POST', body: JSON.stringify({ text: item.question }) })
    const started = Date.now()
    let answer = ''
    while (Date.now() - started < 180_000) {
      const detail = await request(cookie, `/api/tasks/${taskId}`)
      const rows = detail.messages.filter((row) => row.role === 'assistant')
      answer = rows.at(-1)?.text ?? ''
      if (detail.task.status !== 'running' && detail.task.status !== 'queued' && !detail.messages.at(-1)?.streaming) break
      await new Promise((resolve) => setTimeout(resolve, 1_000))
    }
    const negative = item.fact === null
    const ok = negative
      ? /不知道|没说过|没记|没提|没有|不确定/.test(answer)
      : item.answers.some((one) => answer.includes(one))
    results.push({ index, ok, negative, question: item.question, answer: answer.slice(0, 200) })
    console.log(`${ok ? 'ok' : 'MISS'} ${item.question}`)
  }
  const passed = results.filter((one) => one.ok).length
  const targets = fixture.filter((one) => one.fact !== null).length
  const targetPass = results.filter((one) => one.ok && !one.negative).length
  const summary = { passed, total: results.length, targetPass, targets, results }
  console.log(`result: ${passed}/${results.length} (targets ${targetPass}/${targets})`)
  if (out) await writeFile(out, `${JSON.stringify(summary)}\n`)
}
