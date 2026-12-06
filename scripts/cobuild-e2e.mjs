#!/usr/bin/env node
// Throwaway end-to-end for cobuild: open the R26 starter, submit once valid and
// once out of scope, merge, roll back, close. Needs a running instance:
//   BASE=http://127.0.0.1:3021 ADMIN_KEY=... STARTER=apps/api/test/fixtures/cobuild-starter node scripts/cobuild-e2e.mjs
import { execFile } from 'node:child_process'
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const base = process.env.BASE ?? 'http://127.0.0.1:3021'
const adminKey = process.env.ADMIN_KEY ?? ''
const starter = process.env.STARTER
if (!adminKey) throw new Error('ADMIN_KEY is required')
if (!starter) throw new Error('STARTER is required (e.g. apps/api/test/fixtures/cobuild-starter)')

const admin = { 'x-api-key': adminKey }
async function call(url, options = {}) {
  const response = await fetch(`${base}${url}`, options)
  const text = await response.text()
  let body
  try { body = JSON.parse(text) } catch { body = text }
  return { status: response.status, body, headers: response.headers, text }
}
async function user(name) {
  const res = await call('/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: name, password: 'password-123' }) })
  if (res.status !== 200 && res.status !== 201) throw new Error(`register ${name}: ${res.status} ${res.text}`)
  return { cookie: String(res.headers.get('set-cookie')).split(';')[0], id: res.body.user.id }
}
async function wait(url, wanted, headers) {
  for (let i = 0; i < 1200; i += 1) {
    const res = await call(url, { headers })
    const state = res.body?.build?.status ?? res.body?.submission?.status ?? res.body?.task?.status ?? res.body?.status
    if (wanted.includes(state)) return res.body
    if (state === 'failed' || state === 'check_failed') return res.body
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error(`timeout waiting ${wanted}: ${url}`)
}

const temp = await mkdtemp(path.join(os.tmpdir(), 'cobuild-e2e-'))
try {
  const source = path.join(temp, 'starter')
  await cp(starter, source, { recursive: true })
  await run('git', ['init', '-q'], { cwd: source })
  await run('git', ['add', '.'], { cwd: source })
  await run('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.test', 'commit', '-qm', 'fixture'], { cwd: source })
  const tar = path.join(temp, 'starter.tgz')
  await run('tar', ['-czf', tar, '-C', source, '.'])
  const cards = await readFile(path.join(starter, 'cards.json'))
  const form = new FormData()
  form.set('title', '一起做一个国际象棋')
  form.set('brief', '测试共建')
  form.set('mode', 'timed')
  form.set('durationMinutes', '120')
  form.set('template', new Blob([await readFile(tar)], { type: 'application/gzip' }), 'starter.tgz')
  form.set('cards', new Blob([cards], { type: 'application/json' }), 'cards.json')
  const opened = await call('/api/admin/cobuild', { method: 'POST', headers: admin, body: form })
  if (opened.status !== 201) throw new Error(`open: ${opened.status} ${opened.text}`)
  const buildId = opened.body.buildId
  console.log('build', buildId)
  const checked = await call(`/api/admin/cobuild/${buildId}/open-check`, { method: 'POST', headers: admin })
  if (checked.status !== 200) throw new Error(`open-check: ${checked.status} ${checked.text}`)
  const detail = (await call(`/api/cobuild/${buildId}`, { headers: admin })).body
  const cardsOpen = detail.cards.filter((card) => card.status === 'open' && card.type !== 'trial' && card.paths.includes('public/app.js'))
  if (cardsOpen.length < 2) throw new Error(`need two public cards, got ${cardsOpen.length}`)
  const [a, b] = [await user(`e2e-a-${Date.now()}`), await user(`e2e-b-${Date.now()}`)]
  const claimed = []
  for (const [index, person] of [a, b].entries()) {
    const res = await call(`/api/cobuild/${buildId}/cards/${cardsOpen[index].id}/claim`, { method: 'POST', headers: { cookie: person.cookie } })
    if (res.status !== 201) throw new Error(`claim: ${res.status} ${res.text}`)
    claimed.push({ person, taskId: res.body.sideTaskId })
    await new Promise((resolve) => setTimeout(resolve, 2_000))
    await call(`/api/tasks/${res.body.sideTaskId}/stop`, { method: 'POST', headers: { cookie: person.cookie, 'content-type': 'application/json' }, body: '{}' })
    await wait(`/api/tasks/${res.body.sideTaskId}`, ['done', 'failed', 'cancelled'], { cookie: person.cookie })
  }
  const appFile = await call(`/api/tasks/${claimed[0].taskId}/files/content?path=public/app.js`, { headers: { cookie: a.cookie } })
  if (appFile.status !== 200) throw new Error(`read app: ${appFile.status}`)
  const write = (claimedTask, person, file, body) => call(`/api/tasks/${claimedTask}/files/content?path=${encodeURIComponent(file)}`, { method: 'PUT', headers: { cookie: person.cookie, 'content-type': 'text/plain' }, body })
  await write(claimed[0].taskId, a, 'public/app.js', `${appFile.body}\n// e2e\n`)
  const first = await call('/api/cobuild/submissions', { method: 'POST', headers: { cookie: a.cookie, 'content-type': 'application/json' }, body: JSON.stringify({ sideTaskId: claimed[0].taskId, description: '加一行注释' }) })
  if (first.status !== 200) throw new Error(`submit a: ${first.status} ${first.text}`)
  const reviewing = await wait(`/api/cobuild/submissions/${first.body.submissionId}`, ['reviewing'], { cookie: a.cookie })
  if (reviewing.submission.status !== 'reviewing') throw new Error(`check: ${JSON.stringify(reviewing)}`)
  const merged = await call(`/api/admin/cobuild/submissions/${first.body.submissionId}/merge`, { method: 'POST', headers: admin })
  if (merged.status !== 200) throw new Error(`merge: ${merged.status} ${merged.text}`)
  const version = (await call(`/api/cobuild/${buildId}`, { headers: admin })).body.build.pageVersion
  if (version !== 2) throw new Error(`page version ${version}`)
  console.log('merged version', version)

  await write(claimed[1].taskId, b, 'outside.txt', 'x')
  const second = await call('/api/cobuild/submissions', { method: 'POST', headers: { cookie: b.cookie, 'content-type': 'application/json' }, body: JSON.stringify({ sideTaskId: claimed[1].taskId, description: '越界' }) })
  if (second.status !== 403) throw new Error(`expected 403, got ${second.status} ${second.text}`)
  console.log('outside blocked')

  const rolled = await call(`/api/admin/cobuild/merges/${merged.body.mergeId}/rollback`, { method: 'POST', headers: admin, body: JSON.stringify({ reason: 'e2e' }) })
  if (rolled.status !== 200) throw new Error(`rollback: ${rolled.status} ${rolled.text}`)
  const closed = await call(`/api/admin/cobuild/${buildId}/close`, { method: 'POST', headers: admin, body: JSON.stringify({ reason: 'e2e' }) })
  if (closed.status !== 200) throw new Error(`close: ${closed.status} ${closed.text}`)
  console.log('rolled back and closed')
} finally {
  await rm(temp, { recursive: true, force: true })
}
