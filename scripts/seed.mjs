#!/usr/bin/env node
// Idempotent demo seed: admin-managed sample members + one shared space.
// Safe to run on every up; existing users and files are kept.
import { chmod, cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const base = process.env.API_BASE ?? 'http://127.0.0.1:3026'
const storageRoot = path.resolve(process.env.STORAGE_ROOT ?? path.join(root, 'data', 'storage'))
const sharedName = 'team-docs-example'
// Seed talks to the API directly, so it must pass the same edge header nginx would.
const edge = (await readFile(process.env.EDGE_SECRET_FILE ?? path.join(root, 'data', 'run', 'edge.key'), 'utf8')).trim()
const origin = { 'x-zing-edge': edge, 'x-zing-source': 'lan' }

const accountsFile = process.env.ACCOUNTS_FILE ?? path.join(root, 'secrets', 'accounts.txt')
const accounts = (await readFile(accountsFile, 'utf8'))
  .split('\n')
  .filter((line) => line && !line.startsWith('#'))
  .map((line) => line.split('\t'))
  .filter((parts) => parts.length >= 4)

const admin = accounts.find((parts) => parts[3] === 'admin')
if (!admin) throw new Error(`no admin row in ${accountsFile}`)

async function login(username, password) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const response = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...origin },
      body: JSON.stringify({ username, password }),
    }).catch(() => null)
    if (response?.ok) {
      const cookie = response.headers.getSetCookie?.()[0] ?? response.headers.get('set-cookie')
      if (cookie) return cookie.split(';')[0]
    }
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
  throw new Error(`login as ${username} did not succeed within 60s`)
}

async function logout(cookie) {
  const response = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { cookie, ...origin } })
  if (!response.ok) throw new Error(`logout failed: ${response.status}`)
}

const cookie = await login(admin[0], admin[2])
try {
  const headers = { cookie, 'content-type': 'application/json', ...origin }

  const listed = await (await fetch(`${base}/api/admin/users`, { headers })).json()
  const byName = new Map((listed.users ?? []).map((user) => [user.username, user]))

  for (const [username, displayName, password, role] of accounts) {
    if (role !== 'member') continue
    if (byName.has(username)) continue
    const response = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ username, displayName, password }),
    })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) {
      const code = body?.error?.code ?? response.status
      if (code !== 'conflict') throw new Error(`create ${username}: ${JSON.stringify(body)}`)
      continue
    }
    byName.set(username, body.user)
  }

  const members = accounts.filter((parts) => parts[3] === 'member').map((parts) => byName.get(parts[0])).filter(Boolean)
  const adminUser = byName.get(admin[0])
  const grants = [adminUser, ...members].filter(Boolean).map((user) => ({ userId: user.id, mode: 'rw' }))

  const meta = path.join(storageRoot, '.meta')
  await mkdir(meta, { recursive: true })
  const grantsPath = path.join(meta, 'shared-grants.json')
  let all = {}
  try {
    all = JSON.parse(await readFile(grantsPath, 'utf8'))
  } catch {
    all = {}
  }
  all[sharedName] = { grants, createdAt: all[sharedName]?.createdAt ?? new Date().toISOString() }
  await writeFile(grantsPath, `${JSON.stringify(all, null, 2)}\n`)

  const target = path.join(storageRoot, 'shared', sharedName)
  await mkdir(target, { recursive: true })
  const files = await readdir(path.join(root, 'deploy', 'seed', 'shared'))
  for (const file of files) {
    const dest = path.join(target, file)
    await cp(path.join(root, 'deploy', 'seed', 'shared', file), dest, { force: true })
    await chmod(dest, 0o666)
  }
  await chmod(target, 0o777)

  console.log(JSON.stringify({ users: [...byName.keys()], shared: sharedName, grants: grants.length }))
} finally {
  await logout(cookie)
}
