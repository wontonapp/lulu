#!/usr/bin/env node
// Preview gate auth matrix against a throwaway entry on a real task.
// Needs the gate on 3024 and a logged-in account that owns the task.
import { createHmac } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { accounts, api, login, sleep } from './lib.mjs'

const root = path.resolve(import.meta.dirname, '..')
const session = await login(await accounts().then((all) => all.pick(process.env.GATE_USER ?? 'qa-i-wang')))
const listed = await api(session, '/api/tasks')
const taskId = process.env.GATE_TASK ?? listed.body.tasks?.[0]?.id
if (!taskId) throw new Error('account has no task to point the gate at')

const gateBase = process.env.GATE_BASE ?? 'http://192.0.2.10:3024'
const sid = session.cookie.split(';')[0]
const secret = (await readFile(path.join(root, 'secrets', 'preview.key'), 'utf8')).trim()
const dir = path.join(root, 'data', 'artifacts', taskId, 'gate-selftest', 'public')
await mkdir(dir, { recursive: true })
await writeFile(path.join(dir, 'index.html'), '<title>ok</title>')

const mapFile = path.join(root, 'data', 'previews.json')
const map = JSON.parse(await readFile(mapFile, 'utf8').catch(() => '{}'))
const previous = map[taskId]
map[taskId] = `archive:${dir}`
await writeFile(mapFile, JSON.stringify(map))
await sleep(200)
const restore = async () => {
  const now = JSON.parse(await readFile(mapFile, 'utf8').catch(() => '{}'))
  if (previous === undefined) delete now[taskId]
  else now[taskId] = previous
  await writeFile(mapFile, JSON.stringify(now))
  await rm(path.join(root, 'data', 'artifacts', taskId, 'gate-selftest'), { recursive: true, force: true })
}

const exp = Math.floor(Date.now() / 1000) + 60
const viewer = session.user.id
const grant = (task = taskId) => `${exp}.${createHmac('sha256', secret).update(`grant\n${task}\n${viewer}\n${exp}\n`).digest('base64url')}.${viewer}`
const calls = []

async function check(label, pathname, expected, headers = {}) {
  const response = await fetch(`${gateBase}${pathname}`, { headers, redirect: 'manual' })
  calls.push({ label, status: response.status, expected, ok: response.status === expected })
  return response
}

try {
  await check('valid', `/p/${taskId}/${grant()}/index.html`, 200)
  await check('unsigned', `/p/${taskId}/index.html`, 401)
  await check('forged', `/p/${taskId}/${exp}.bad.${viewer}/index.html`, 403)
  await check('expired', `/p/${taskId}/${(exp - 3600)}.${createHmac('sha256', secret).update(`grant\n${taskId}\n${viewer}\n${exp - 3600}\n`).digest('base64url')}.${viewer}/index.html`, 403)
  await check('other task', `/p/not-${taskId}/${grant()}/index.html`, 403)
  const post = await fetch(`${gateBase}/p/${taskId}/${grant()}/index.html`, { method: 'POST' })
  calls.push({ label: 'method', status: post.status, expected: 405, ok: post.status === 405 })

  const ok = await fetch(`${gateBase}/p/${taskId}/${grant()}/index.html`)
  calls.push({ label: 'no cookie', status: ok.headers.get('set-cookie') === null ? 'ok' : 'bad', expected: 'ok', ok: ok.headers.get('set-cookie') === null })
  calls.push({ label: 'sandbox', status: (ok.headers.get('content-security-policy') ?? '').includes('allow-same-origin') ? 'bad' : 'ok', expected: 'ok', ok: (ok.headers.get('content-security-policy') ?? '').startsWith('sandbox ') })
  const under = await fetch(`${gateBase}/p/${taskId}/${grant()}/%2e%2e%2f%2e%2e%2findex.html`)
  calls.push({ label: 'underflow', status: under.status, expected: 403, ok: under.status === 403 })

  const body = await ok.text()
  calls.push({ label: 'body', status: body.includes('<title>ok</title>') ? 'ok' : 'bad', expected: 'ok', ok: body.includes('<title>ok</title>') })
} finally {
  await restore()
}

for (const call of calls) console.log(`${call.ok ? 'ok  ' : 'FAIL'} ${call.label} -> ${call.status} (want ${call.expected})`)
process.exit(calls.every((call) => call.ok) ? 0 : 1)
