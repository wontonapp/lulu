import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import FormData from 'form-data'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { item } from '../src/connectors/adapters/types.js'
import { withinRoot } from '../src/connectors/skills.js'

// Git clones are the only network part of these previews.
vi.mock('../src/connectors/skills.js', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    cloneAt: async (_config: unknown, _url: string, _commit: string, dest: string) => {
      await mkdir(dest, { recursive: true })
      await writeFile(path.join(dest, 'SKILL.md'), '---\nname: root-skill\ndescription: 根目录技能\n---\n正文')
    },
  }
})

const run = promisify(execFile)
const closers: (() => Promise<void>)[] = []

async function harness(): Promise<{ built: BuiltApp; cookie: string; userId: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-skill-'))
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
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  const cookie = ((Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']) ?? '').split(';')[0] ?? ''
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  return { built, cookie, userId: (me.json() as { user: { id: string } }).user.id }
}

/** A zip whose wrapper folder and SKILL.md follow the spec. */
async function skillZip(): Promise<Buffer> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'skill-src-'))
  try {
    await writeFile(
      path.join(dir, 'SKILL.md'),
      '---\nname: weekly-report\ndescription: 按部门表格汇总周报。用到周报、汇总、部门数据时用。\n---\n\n第一步读 table.csv，然后按部门求和。\n',
    )
    await writeFile(path.join(dir, 'table.csv'), 'dept,n\na,1\n')
    const out = path.join(dir, 'skill.zip')
    await run('zip', ['-qr', out, '.'], { cwd: dir })
    return await (await import('node:fs/promises')).readFile(out)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

beforeEach(() => {
  closers.length = 0
})

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

describe('skill connector', () => {
  it('installs an uploaded skill, lists name and description only, and loads the body on use', async () => {
    const { built, cookie, userId } = await harness()
    const form = new FormData()
    form.append('file', await skillZip(), { filename: 'skill.zip', contentType: 'application/zip' })
    const preview = await built.app.inject({
      method: 'POST',
      url: '/api/connectors/preview/skill-zip',
      headers: { cookie, ...form.getHeaders() },
      payload: form.getBuffer(),
    })
    expect(preview.statusCode, preview.body).toBe(200)
    const body = preview.json() as { previewId: string; tools: { name: string; description: string; dir: string }[]; version: string | null }
    expect(body.tools).toHaveLength(1)
    expect(body.tools[0]?.name).toBe('weekly-report')
    expect(body.version).toBeNull()
    expect(body.tools[0]?.description).toContain('周报')

    const installed = await built.app.inject({ method: 'POST', url: '/api/connectors', headers: { cookie }, payload: { previewId: body.previewId } })
    expect(installed.statusCode, installed.body).toBe(201)
    const id = (installed.json() as { id: string }).id
    const view = built.connectorStore.view(userId, id)
    expect(view?.tools[0]?.description).toContain('周报')
    expect(JSON.stringify(view)).not.toContain('第一步')

    const loaded = (await built.connectors.callTool(userId, id, 'task-1', 'weekly-report', {})) as { content: string; path: string }
    expect(loaded.content).toContain('第一步读 table.csv')
    expect(loaded.path.endsWith("/weekly-report")).toBe(true)
  })

  it('rejects a zip without SKILL.md', async () => {
    const { built, cookie } = await harness()
    const dir = await mkdtemp(path.join(os.tmpdir(), 'skill-bad-'))
    await writeFile(path.join(dir, 'readme.txt'), 'hi')
    const out = path.join(dir, 'bad.zip')
    await run('zip', ['-qr', out, '.'], { cwd: dir })
    const file = await (await import('node:fs/promises')).readFile(out)
    const form = new FormData()
    form.append('file', file, { filename: 'bad.zip', contentType: 'application/zip' })
    const preview = await built.app.inject({
      method: 'POST',
      url: '/api/connectors/preview/skill-zip',
      headers: { cookie, ...form.getHeaders() },
      payload: form.getBuffer(),
    })
    expect(preview.statusCode).toBe(422)
    expect((preview.json() as { error: { category: string } }).error.category).toBe('upstream_error')
    await rm(dir, { recursive: true, force: true })
  })
})

it('overwrites dirty proxy vars and fails closed without a proxy', async () => {
  const { gitEnv } = await import('../src/connectors/skills.js')
  const saved = { ...process.env }
  Object.assign(process.env, {
    http_proxy: 'http://127.0.0.1:7890',
    HTTPS_PROXY: 'http://127.0.0.1:7890',
    ALL_PROXY: 'socks5://127.0.0.1:1080',
    all_proxy: 'socks5://127.0.0.1:1080',
    NO_PROXY: 'localhost,127.0.0.1',
    no_proxy: 'localhost,127.0.0.1',
  })
  try {
    const env = gitEnv({ connectorAllowPrivate: false, connectorProxy: 'http://10.0.0.2:3129', pushProxy: 'http://127.0.0.1:7890' } as never)
    for (const key of ['http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY']) expect(env[key]).toBe('http://10.0.0.2:3129')
    for (const key of ['ALL_PROXY', 'all_proxy', 'NO_PROXY', 'no_proxy']) expect(env[key]).toBeUndefined()
    let failure: unknown
    try {
      gitEnv({ connectorAllowPrivate: false, connectorProxy: '' } as never)
    } catch (error) {
      failure = error
    }
    expect(failure).toMatchObject({ category: 'egress_blocked' })
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]
    Object.assign(process.env, saved)
  }
})

describe('skill subpath boundary', () => {
  it('accepts the root itself and anything below it, rejects escapes', () => {
    expect(withinRoot('/data/tmp', '/data/tmp')).toBe(true)
    expect(withinRoot('/data/tmp', '/data/tmp/skills/x')).toBe(true)
    expect(withinRoot('/data/tmp', '/data/tmp-sibling')).toBe(false)
    expect(withinRoot('/data/tmp', '/data/tmp/../storage')).toBe(false)
  })

  it('previews a git skill without a subpath', async () => {
    const { built, userId } = await harness()
    const view = await built.connectors.preview(userId, { git: 'https://github.com/example/skills', commit: 'a'.repeat(40) })
    expect(view.tools).toHaveLength(1)
    expect(view.tools[0]!.name).toBe('root-skill')
  })

  it('rejects a subpath that leaves the clone and removes the temp tree', async () => {
    const { built, userId } = await harness()
    built.connectors.index.put('skill-anthropic', item('skill-anthropic', 'skills/x/SKILL.md', { title: 'x', payload: { path: 'skills/x/SKILL.md' } }))
    vi.spyOn(built.connectors.index, 'resolve').mockResolvedValueOnce({
      kind: 'skill',
      git: { url: 'https://github.com/example/skills', commit: 'a'.repeat(40), subpath: '../../storage' },
      domains: [],
      fields: [],
      version: null,
    })
    await expect(built.connectors.preview(userId, { source: 'skill-anthropic', ref: 'skills/x/SKILL.md' })).rejects.toThrow(/跑出了仓库/)
    const dir = path.join(built.config.dataDir, 'connector-tmp')
    expect(await readdir(dir).catch(() => [])).toEqual([])
  })
})
