import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { HELP_EXEMPT, matchesRoute, ROUTES } from '@web/routes'
import { buildApp, type BuiltApp } from '../src/app.js'
import { HELP_SKILL, readHelp } from '../src/connectors/builtin.js'
import { exposeConnectorTools } from '../src/connectors/expose.js'

const HELP_DIR = path.resolve(import.meta.dirname, '../../../apps/web/public/help')
const closers: (() => Promise<void>)[] = []

async function pages(): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (const name of await readdir(HELP_DIR)) {
    if (name.endsWith('.md')) out.set(name, await readFile(path.join(HELP_DIR, name), 'utf8'))
  }
  return out
}

function links(text: string): string[] {
  return [...text.matchAll(/\]\((\/[^)\s]*)\)/g)].map((match) => (match[1] as string).replace(/[?#].*$/, ''))
}

async function harness(): Promise<{ built: BuiltApp; cookie: string; userId: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-help-'))
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  const built = await buildApp({
    config: {
      dataDir: path.join(dir, 'data'),
      storageRoot: path.join(dir, 'storage'),
      artifactsDir: path.join(dir, 'artifacts'),
      dbPath: path.join(dir, 'test.db'),
      sessionSecret: 'test-session-secret',
      previewSecret: 'test-preview-secret',
      apiKey: 'test-ops-key',
      adminPasswordFile: passwordFile,
      modelApiKey: 'test',
      execUrl: 'http://127.0.0.1:1',
    },
    logger: false,
  })
  await built.app.ready()
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  const cookie = ((Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']) ?? '').split(';')[0] ?? ''
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  return { built, cookie, userId: (me.json() as { user: { id: string } }).user.id }
}

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

describe('help docs', () => {
  it('only links to routes that exist', async () => {
    const broken: string[] = []
    for (const [name, text] of await pages()) {
      for (const link of links(text)) if (!matchesRoute(link)) broken.push(`${name} → ${link}`)
    }
    expect(broken).toEqual([])
  })

  it('every link under /help points at a page file', async () => {
    const known = await pages()
    const broken: string[] = []
    for (const [name, text] of known) {
      for (const link of links(text).filter((one) => one.startsWith('/help/'))) {
        if (!known.has(`${link.slice('/help/'.length)}.md`)) broken.push(`${name} → ${link}`)
      }
    }
    expect(broken).toEqual([])
  })

  it('covers every page or lists it as not needing help', async () => {
    const all = [...await pages()].flatMap(([, text]) => links(text))
    const covered = new Set(all)
    const missing: string[] = []
    for (const route of ROUTES) {
      if (HELP_EXEMPT[route.path] || covered.has(route.path)) continue
      const parent = route.path.replace(/\/[^/]+$/, '') || '/'
      const pattern = new RegExp(`^${route.path.replace(/:[^/]+/g, '[^/]+')}$`)
      if (route.path.includes(':') && (covered.has(parent) || all.some((link) => pattern.test(link)))) continue
      missing.push(route.path)
    }
    expect(missing).toEqual([])
  })

  it('keeps exemptions pointing at real routes', () => {
    const paths = new Set(ROUTES.map((route) => route.path))
    expect(Object.keys(HELP_EXEMPT).filter((path) => !paths.has(path))).toEqual([])
  })
})

describe('builtin help skill', () => {
  it('says in its description which features it answers about', () => {
    const description = /^description: (.*)$/m.exec(HELP_SKILL)?.[1] ?? ''
    for (const word of ['主动来看看', '记忆', '模型', '定时', '连接']) expect(description).toContain(word)
  })

  it('reads a page and refuses paths outside the help directory', async () => {
    expect((await readHelp('index.md')).content).toContain('# 噜噜帮助')
    await expect(readHelp('../routes.ts')).rejects.toThrow()
    await expect(readHelp('/etc/passwd')).rejects.toThrow()
    await expect(readHelp('nope.md')).rejects.toThrow()
  })

  it('is installed for everyone, cannot be removed and can be switched off', async () => {
    const { built, cookie, userId } = await harness()
    const listed = await built.app.inject({ method: 'GET', url: '/api/connectors', headers: { cookie } })
    const rows = (listed.json() as { connectors: { id: string; source: string; enabled: boolean }[] }).connectors
    const builtin = rows.find((row) => row.source === 'builtin')
    expect(builtin?.enabled).toBe(true)
    expect(exposeConnectorTools(built.connectorStore, userId)).toHaveLength(0)

    const removed = await built.app.inject({ method: 'DELETE', url: `/api/connectors/${builtin?.id}`, headers: { cookie } })
    expect((removed.json() as { removed: boolean }).removed).toBe(false)
    const again = await built.app.inject({ method: 'GET', url: '/api/connectors', headers: { cookie } })
    expect((again.json() as { connectors: unknown[] }).connectors).toHaveLength(1)

    const off = await built.app.inject({ method: 'PATCH', url: `/api/connectors/${builtin?.id}`, headers: { cookie }, payload: { enabled: false } })
    expect((off.json() as { connector: { enabled: boolean } }).connector.enabled).toBe(false)
    expect(built.connectorStore.forUser(userId)).toEqual([])
    const on = await built.app.inject({ method: 'PATCH', url: `/api/connectors/${builtin?.id}`, headers: { cookie }, payload: { enabled: true } })
    expect((on.json() as { connector: { enabled: boolean } }).connector.enabled).toBe(true)
  })

  it('returns the skill body and a help page through the tool call', async () => {
    const { built, cookie } = await harness()
    const listed = await built.app.inject({ method: 'GET', url: '/api/connectors', headers: { cookie } })
    const builtin = (listed.json() as { connectors: { id: string; source: string }[] }).connectors.find((row) => row.source === 'builtin')!
    const skill = await built.app.inject({ method: 'POST', url: `/api/connectors/${builtin.id}/call`, headers: { cookie }, payload: { tool: 'zings-help' } })
    expect((skill.json() as { result: { content: string } }).result.content).toContain('read_help')
    const page = await built.app.inject({ method: 'POST', url: `/api/connectors/${builtin.id}/call`, headers: { cookie }, payload: { tool: 'read_help', args: { path: 'shop.md' } } })
    expect((page.json() as { result: { content: string } }).result.content).toContain('/pets/shop')
    const bad = await built.app.inject({ method: 'POST', url: `/api/connectors/${builtin.id}/call`, headers: { cookie }, payload: { tool: 'read_help', args: { path: '../x.md' } } })
    expect(bad.statusCode).toBe(422)
  })
})
