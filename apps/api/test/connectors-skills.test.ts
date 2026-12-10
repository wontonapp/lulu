import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import FormData from 'form-data'
import spdxFull from 'spdx-license-list/full.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { item } from '../src/connectors/adapters/types.js'
import { ConnectorError } from '../src/connectors/types.js'
import { measureTree, withinRoot } from '../src/connectors/skills.js'

// Git clones are the only network part of these previews.
const state = vi.hoisted(() => ({ revision: 1, fail: false }))
vi.mock('../src/connectors/skills.js', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    remoteHead: async () => '0123456789abcdef0123456789abcdef01234567',
    cloneAt: async (_config: unknown, url: string, _commit: string, dest: string) => {
      const parts = new URL(url).pathname.split('/').filter(Boolean)
      const repo = parts[1] ?? ''
      if (repo === 'private') throw new ConnectorError('repo_missing', '仓库不存在，或者是私有仓库')
      if (repo === 'good' && state.fail) throw new ConnectorError('connect_failed', '拉取技能失败')
      if (repo === 'offline') throw new ConnectorError('connect_failed', '拉取技能失败')
      await mkdir(dest, { recursive: true })
      if (repo === 'noskill') {
        await writeFile(path.join(dest, 'README.md'), 'no skill')
        return
      }
      if (repo === 'links') {
        const outside = `${dest}-outside`
        await mkdir(outside, { recursive: true })
        await writeFile(path.join(outside, 'SKILL.md'), '---\nname: outside\ndescription: 外面\n---\nOUTSIDE-SECRET')
        await writeFile(path.join(outside, 'LICENSE'), 'OUTSIDE-SECRET')
        await symlink(path.join(outside, 'SKILL.md'), path.join(dest, 'SKILL.md'))
        await symlink(path.join(outside, 'LICENSE'), path.join(dest, 'LICENSE'))
        return
      }
      if (repo === 'team') {
        await writeFile(path.join(dest, 'LICENSE'), CC)
        await mkdir(path.join(dest, 'team', 'helper'), { recursive: true })
        await writeFile(path.join(dest, 'team', 'helper', 'SKILL.md'), `---\nname: helper\ndescription: 团队目录里的技能 v${state.revision}\nlicense: Apache-2.0\n---\n正文`)
        return
      }
      if (repo === 'headingle') {
        await writeFile(path.join(dest, 'LICENSE'), `License\n\n${MIT}`)
        await writeFile(path.join(dest, 'SKILL.md'), '---\nname: headingle\ndescription: 标题技能\n---\n正文')
        return
      }
      const licenses: Record<string, string> = { apache: APACHE, gpl: GPL, mpl: MPL, bsd: BSD, bsdrights: `${'Copyright 2026 Example. '.repeat(30)}\nAll rights reserved.\n\n${BSD}`, isc: ISC, polyform: PYFORM, proprietary: PROPRIETARY, unknownlic: UNKNOWN }
      if (repo === 'nolicense') {
        await writeFile(path.join(dest, 'SKILL.md'), '---\nname: bare\ndescription: 没写许可证的技能\n---\n正文')
        return
      }
      if (repo === 'unlicensed') {
        await writeFile(path.join(dest, 'package.json'), JSON.stringify({ license: 'UNLICENSED' }))
        await writeFile(path.join(dest, 'SKILL.md'), '---\nname: unlicensed\ndescription: 未授权技能\n---\n正文')
        return
      }
      if (repo === 'priority') {
        await writeFile(path.join(dest, 'package.json'), JSON.stringify({ license: 'UNLICENSED' }))
        await writeFile(path.join(dest, 'LICENSE'), MIT)
        await writeFile(path.join(dest, 'SKILL.md'), '---\nname: priority\ndescription: 顺序技能\n---\n正文')
        return
      }
      if (licenses[repo]) {
        await writeFile(path.join(dest, 'LICENSE'), licenses[repo])
        await writeFile(path.join(dest, 'SKILL.md'), `---\nname: ${repo}\ndescription: ${repo} 技能\n---\n正文`)
        return
      }
      await writeFile(path.join(dest, 'LICENSE'), MIT)
      await writeFile(path.join(dest, 'SKILL.md'), `---\nname: root-skill\ndescription: 根目录技能 v${state.revision}\n---\n正文`)
    },
  }
})

const run = promisify(execFile)
const MIT = spdxFull.MIT!.licenseText
const APACHE = spdxFull['Apache-2.0']!.licenseText
const GPL = spdxFull['GPL-3.0-only']!.licenseText
const MPL = spdxFull['MPL-2.0']!.licenseText
const BSD = spdxFull['BSD-3-Clause']!.licenseText
const ISC = spdxFull.ISC!.licenseText
const CC = spdxFull['CC-BY-NC-4.0']!.licenseText
const PYFORM = spdxFull['PolyForm-Noncommercial-1.0.0']!.licenseText
const PROPRIETARY = `Proprietary Software License\n\nAll rights reserved. Use is not permitted without a paid license.`
const UNKNOWN = `Custom Terms

Ask the author before redistribution.`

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
  state.revision = 1
  state.fail = false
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

  it('installs from a plain GitHub URL, shows its license, disables and deletes it', async () => {
    const { built, cookie, userId } = await harness()
    const preview = await built.app.inject({
      method: 'POST', url: '/api/connectors/preview', headers: { cookie },
      payload: { url: 'https://github.com/acme/good' },
    })
    expect(preview.statusCode, preview.body).toBe(200)
    const body = preview.json() as { previewId: string; license: string }
    expect(body.license).toBe('MIT 许可')

    const installed = await built.app.inject({ method: 'POST', url: '/api/connectors', headers: { cookie }, payload: { previewId: body.previewId } })
    expect(installed.statusCode, installed.body).toBe(201)
    const id = (installed.json() as { id: string }).id
    expect(built.connectorStore.view(userId, id)?.license).toBe('MIT 许可')
    expect(built.connectors.catalog.entries(userId).some((row) => row.connectorId === id)).toBe(true)

    const listed = await built.app.inject({ method: 'GET', url: '/api/connectors', headers: { cookie } })
    const row = (listed.json() as { connectors: { id: string; license: string; enabled: boolean }[] }).connectors.find((entry) => entry.id === id)
    expect(row).toMatchObject({ license: 'MIT 许可', enabled: true })

    expect((await built.app.inject({ method: 'PATCH', url: `/api/connectors/${id}`, headers: { cookie }, payload: { enabled: false } })).statusCode).toBe(200)
    expect(built.connectors.catalog.entries(userId).some((entry) => entry.connectorId === id)).toBe(false)
    expect((await built.app.inject({ method: 'PATCH', url: `/api/connectors/${id}`, headers: { cookie }, payload: { enabled: true } })).statusCode).toBe(200)
    expect(built.connectors.catalog.entries(userId).some((entry) => entry.connectorId === id)).toBe(true)

    expect((await built.app.inject({ method: 'DELETE', url: `/api/connectors/${id}`, headers: { cookie } })).json()).toEqual({ removed: true })
    expect(built.connectors.catalog.entries(userId).some((entry) => entry.connectorId === id)).toBe(false)
    expect(built.connectorStore.view(userId, id)).toBeUndefined()
    await expect(readdir(path.join(built.config.storageRoot, 'users', userId, 'home', '.skills', id))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('updates in place without nesting and keeps the old skill when refresh fails', async () => {
    const { built, cookie, userId } = await harness()
    state.revision = 1
    state.fail = false
    const preview = await built.app.inject({ method: 'POST', url: '/api/connectors/preview', headers: { cookie }, payload: { url: 'https://github.com/acme/good' } })
    const installed = await built.app.inject({ method: 'POST', url: '/api/connectors', headers: { cookie }, payload: { previewId: (preview.json() as { previewId: string }).previewId } })
    const id = (installed.json() as { id: string }).id
    const file = path.join(built.config.storageRoot, 'users', userId, 'home', '.skills', id, 'root-skill', 'SKILL.md')

    state.revision = 2
    expect((await built.app.inject({ method: 'POST', url: `/api/connectors/${id}/update`, headers: { cookie } })).statusCode).toBe(200)
    expect(await readFile(file, 'utf8')).toContain('v2')
    await expect(readdir(path.join(path.dirname(file), 'root-skill'))).rejects.toMatchObject({ code: 'ENOENT' })

    state.revision = 3
    state.fail = true
    expect((await built.app.inject({ method: 'POST', url: `/api/connectors/${id}/update`, headers: { cookie } })).statusCode).toBe(422)
    expect(await readFile(file, 'utf8')).toContain('v2')
  })

  it('installs one skill directory from a tree URL and prefers the repo license', async () => {
    const { built, cookie, userId } = await harness()
    const preview = await built.app.inject({
      method: 'POST', url: '/api/connectors/preview', headers: { cookie },
      payload: { url: 'https://github.com/acme/team/tree/main/team/helper' },
    })
    expect(preview.statusCode, preview.body).toBe(200)
    const body = preview.json() as { previewId: string; name: string; license: string; tools: { name: string }[] }
    expect(body.name).toBe('helper')
    expect(body.license).toBe('非商业许可')
    expect(body.tools.map((tool) => tool.name)).toEqual(['helper'])

    const installed = await built.app.inject({ method: 'POST', url: '/api/connectors', headers: { cookie }, payload: { previewId: body.previewId } })
    const id = (installed.json() as { id: string }).id
    expect(built.connectorStore.view(userId, id)?.ref).toBe('https://github.com/acme/team/tree/main/team/helper')
    expect(built.connectorStore.view(userId, id)?.license).toBe('非商业许可')
    state.revision = 2
    expect((await built.app.inject({ method: 'POST', url: `/api/connectors/${id}/update`, headers: { cookie } })).statusCode).toBe(200)
    const file = path.join(built.config.storageRoot, 'users', userId, 'home', '.skills', id, 'helper', 'SKILL.md')
    expect(await readFile(file, 'utf8')).toContain('v2')
    expect(built.connectorStore.view(userId, id)?.ref).toBe('https://github.com/acme/team/tree/main/team/helper')
  })

  it('rejects an empty plugin bundle instead of installing a broken skill', async () => {
    const { built, cookie, userId } = await harness()
    built.connectors.index.put('plugin-codex', item('plugin-codex', 'acme/empty', { title: '空插件', payload: {} }))
    vi.spyOn(built.connectors.index, 'resolve').mockResolvedValue({ kind: 'bundle', items: [], unsupported: [], domains: [], fields: [] })
    const preview = await built.app.inject({ method: 'POST', url: '/api/connectors/preview', headers: { cookie }, payload: { source: 'plugin-codex', ref: 'acme/empty' } })
    expect(preview.statusCode, preview.body).toBe(200)
    const installed = await built.app.inject({ method: 'POST', url: '/api/connectors', headers: { cookie }, payload: { previewId: (preview.json() as { previewId: string }).previewId } })
    expect(installed.statusCode).toBe(400)
    expect((installed.json() as { error: { category: string } }).error.category).toBe('invalid_input')
    expect(built.connectorStore.list(userId).filter((row) => row.source === 'index')).toHaveLength(0)
  })

  it('rolls back a failed install without a dirty row or orphan preview', async () => {
    const { built, cookie, userId } = await harness()
    const preview = async (): Promise<string> => {
      const reply = await built.app.inject({ method: 'POST', url: '/api/connectors/preview', headers: { cookie }, payload: { url: 'https://github.com/acme/good' } })
      return (reply.json() as { previewId: string }).previewId
    }
    const first = await preview()
    await rm(path.join(built.config.storageRoot, 'users', userId, 'home', '.skills', first), { recursive: true, force: true })
    const missing = await built.app.inject({ method: 'POST', url: '/api/connectors', headers: { cookie }, payload: { previewId: first } })
    expect(missing.statusCode).toBe(422)
    expect((missing.json() as { error: { category: string; message: string } }).error.category).toBe('not_installed')
    expect(missing.body).not.toContain('/tmp/')

    const second = await preview()
    vi.spyOn(built.connectorStore, 'create').mockImplementationOnce(() => { throw new Error(path.join(built.config.dataDir, 'x')) })
    const failed = await built.app.inject({ method: 'POST', url: '/api/connectors', headers: { cookie }, payload: { previewId: second } })
    expect(failed.statusCode).toBe(422)
    expect(failed.body).not.toContain(built.config.dataDir)
    expect(built.connectorStore.list(userId).filter((row) => row.source === 'skill_git')).toHaveLength(0)
    expect(await readdir(path.join(built.config.storageRoot, 'users', userId, 'home', '.skills'))).toEqual([])
  })

  it('says when a repo has no license', async () => {
    const { built, cookie } = await harness()
    const preview = await built.app.inject({
      method: 'POST', url: '/api/connectors/preview', headers: { cookie },
      payload: { url: 'https://raw.githubusercontent.com/acme/nolicense/main/SKILL.md' },
    })
    expect(preview.statusCode, preview.body).toBe(200)
    expect((preview.json() as { license: string }).license).toBe('没写许可证')
  })

  it('names standard license bodies and never maps unknown text to an open license', async () => {
    const { built, cookie } = await harness()
    for (const [repo, expected] of [['apache', 'Apache 许可'], ['gpl', 'GPL 许可'], ['mpl', 'MPL 许可'], ['bsd', 'BSD 许可'], ['bsdrights', 'BSD 许可'], ['isc', 'ISC 许可'], ['headingle', 'MIT 许可'], ['polyform', '非商业许可'], ['proprietary', '未写明开源许可'], ['unlicensed', '未写明开源许可'], ['unknownlic', '其他许可'], ['priority', 'MIT 许可']]) {
      const preview = await built.app.inject({ method: 'POST', url: '/api/connectors/preview', headers: { cookie }, payload: { url: `https://github.com/acme/${repo}` } })
      expect((preview.json() as { license: string }).license, repo).toBe(expected)
    }
  })

  it('refuses symlinked files and never returns their target content', async () => {
    const { built, cookie } = await harness()
    const preview = await built.app.inject({ method: 'POST', url: '/api/connectors/preview', headers: { cookie }, payload: { url: 'https://github.com/acme/links' } })
    expect(preview.statusCode).toBe(422)
    expect((preview.json() as { error: { message: string; category: string } }).error.category).toBe('upstream_error')
    expect(preview.body).not.toContain('OUTSIDE-SECRET')
  })

  it('separates bad addresses, missing/private repos, empty repos and network failures', async () => {
    const { built, cookie } = await harness()
    const cases = [
      ['https://github.com/acme', 'invalid_input'],
      ['https://github.com/acme/repo/tree/main/%2e%2e/%2e%2e/storage', 'invalid_input'],
      ['https://github.com/acme/repo/%ZZ', 'invalid_input'],
      ['https://token' + '@github.com/acme/repo', 'invalid_input'],
      ['https://github.com:8443/acme/repo', 'invalid_input'],
      ['https://github.com/acme/repo/skills/foo', 'invalid_input'],
      ['https://github.com/acme/..git', 'invalid_input'],
      ['https://github.com/acme/...git', 'invalid_input'],
      ['https://github.com/acme/private', 'repo_missing'],
      ['https://github.com/acme/noskill', 'no_skill'],
      ['https://github.com/acme/offline', 'connect_failed'],
    ]
    for (const [url, category] of cases) {
      const preview = await built.app.inject({ method: 'POST', url: '/api/connectors/preview', headers: { cookie }, payload: { url } })
      expect((preview.json() as { error: { category: string } }).error.category, url).toBe(category)
    }
  })

  it('keeps installed skills per user', async () => {
    const { built, cookie, userId } = await harness()
    const preview = await built.app.inject({ method: 'POST', url: '/api/connectors/preview', headers: { cookie }, payload: { url: 'https://github.com/acme/good' } })
    await built.app.inject({ method: 'POST', url: '/api/connectors', headers: { cookie }, payload: { previewId: (preview.json() as { previewId: string }).previewId } })
    const register = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: `skill-peer-${Math.random().toString(36).slice(2, 8)}`, password: 'password-123' } })
    const peerCookie = ((Array.isArray(register.headers['set-cookie']) ? register.headers['set-cookie'][0] : register.headers['set-cookie']) ?? '').split(';')[0] ?? ''
    const peerId = (register.json() as { user: { id: string } }).user.id
    await built.app.inject({ method: 'GET', url: '/api/connectors', headers: { cookie: peerCookie } })
    expect(built.connectors.catalog.entries(userId).length).toBeGreaterThan(0)
    expect(built.connectors.catalog.entries(peerId)).toHaveLength(0)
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

it('caps cloned trees by file count and file size', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'skill-limits-'))
  try {
    await Promise.all(Array.from({ length: 2_001 }, (_, index) => writeFile(path.join(dir, `f-${index}`), 'x')))
    await expect(measureTree(dir)).rejects.toMatchObject({ category: 'upstream_error' })
    await rm(dir, { recursive: true, force: true })
    await mkdir(dir)
    await writeFile(path.join(dir, 'big'), Buffer.alloc(20 * 1024 * 1024 + 1))
    await expect(measureTree(dir)).rejects.toMatchObject({ category: 'upstream_error' })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
})
