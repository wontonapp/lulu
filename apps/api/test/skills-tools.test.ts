import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

import FormData from 'form-data'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { buildConnectorToolbox } from '../src/connectors/agent-tools.js'
import { parseSkill } from '../src/connectors/skills.js'
import { Paths } from '../src/paths.js'
import { executeTool, type ToolContext } from '../src/tools.js'
import type { TaskRow } from '../src/db.js'

const closers: (() => Promise<void>)[] = []
const servers: http.Server[] = []

async function harness(failTranslation = false): Promise<{ built: BuiltApp; cookie: string; userId: string; task: TaskRow; paths: Paths }> {
  const server = http.createServer((request, response) => {
    let body = ''
    request.on('data', (part) => { body += part })
    request.on('end', () => {
      const request_ = JSON.parse(body || '{}') as { tools?: unknown }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: request_.tools ? '好' : failTranslation ? '[]' : '[{"text":"整理表格","tools":[]}]' } }] }))
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no address')
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-skill-tools-'))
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
      modelBaseUrl: `http://127.0.0.1:${(address as { port: number }).port}/v1`,
      execUrl: 'http://127.0.0.1:1',
    },
    logger: false,
  })
  await built.app.ready()
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  const cookie = ((Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']) ?? '').split(';')[0] ?? ''
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  const userId = (me.json() as { user: { id: string } }).user.id
  const task = built.db.ensureMainTask(userId)
  const paths = new Paths(built.config)
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  return { built, cookie, userId, task, paths }
}

async function install(built: BuiltApp, cookie: string, body: string, files: Record<string, string> = {}): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'skill-src-'))
  let out: string
  try {
    await writeFile(path.join(dir, 'SKILL.md'), `---\nname: table-tidy\ndescription: ${body}\n---\n第一行\n第二行\n`)
    await mkdir(path.join(dir, 'scripts'), { recursive: true })
    for (const [name, text] of Object.entries(files)) await writeFile(path.join(dir, name), text)
    out = path.join(os.tmpdir(), `skill-${Date.now()}-${Math.random()}.zip`)
    // Static import cannot be used: this is a test fixture helper, not a module boundary.
    const zipped = Promise.withResolvers<void>()
    execFile('zip', ['-qr', out, '.'], { cwd: dir }, (error) => (error ? zipped.reject(error) : zipped.resolve()))
    await zipped.promise
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  const form = new FormData()
  form.append('file', await readFile(out), { filename: 'skill.zip', contentType: 'application/zip' })
  const preview = await built.app.inject({ method: 'POST', url: '/api/connectors/preview/skill-zip', headers: { ...form.getHeaders(), cookie }, payload: form.getBuffer() })
  const previewId = (preview.json() as { previewId: string }).previewId
  const installed = await built.app.inject({ method: 'POST', url: '/api/connectors', headers: { cookie }, payload: { previewId, name: '表格整理' } })
  await rm(out, { force: true })
  return (installed.json() as { id: string }).id
}

function ctx(input: { built: BuiltApp; userId: string; task: TaskRow; paths: Paths; acting?: string; visitor?: boolean }): ToolContext {
  return {
    taskId: input.task.id,
    userId: input.userId,
    actingUserId: input.acting ?? input.userId,
    visitor: input.visitor,
    timezone: 'Asia/Shanghai',
    config: input.built.config,
    db: input.built.db,
    paths: input.paths,
    connectors: input.built.connectors,
    exec: input.built.exec,
    preview: {} as never,
    signal: AbortSignal.timeout(5_000),
    publish: async () => undefined,
    plan: {} as never,
    ask: async () => undefined,
    remember: async () => undefined,
    skillPages: new Map(),
  } as unknown as ToolContext
}

beforeEach(() => {
  closers.length = 0
})

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
  for (const server of servers.splice(0)) await new Promise<void>((resolve) => server.close(() => resolve()))
})

describe('skill tools', () => {
  it('loads a body in pages and reports the rest', async () => {
    const { built, cookie, userId, task, paths } = await harness()
    const connectorId = await install(built, cookie, '整理表格')
    expect(built.connectors.catalog.entries(userId).map((row) => row.id)).toEqual(['table-tidy'])
    expect(built.connectorStore.forUser(userId)).toEqual([])
    await built.connectors.disconnect(userId, connectorId)
    expect(built.connectors.catalog.entries(userId)).toEqual([])
    const again = await install(built, cookie, '整理表格')
    expect(built.connectors.catalog.entries(userId).map((row) => row.id)).toEqual(['table-tidy-2'])
    await built.connectors.disconnect(userId, again)
    await install(built, cookie, '整理表格')
    const result = (await executeTool('skill_load', { id: 'table-tidy-3', offset: 4, limit: 1 }, ctx({ built, userId, task, paths }))) as {
      content: string
      page: { total: number; next?: number }
    }
    expect(result.content).toContain('第一行')
    expect(result.page.total).toBeGreaterThan(1)
  })

  it('translates an English description when the install path asks', async () => {
    const { built, cookie, userId } = await harness()
    const connectorId = await install(built, cookie, 'tidy the table')
    const lines = await built.connectors.localizeSkills(userId, connectorId)
    expect(lines[0]).toMatchObject({ line: '整理表格', translated: true })
    expect(built.connectors.catalog.entries(userId)[0]?.line).toBe('整理表格')
  })

  it('keeps the English line when translation fails', async () => {
    const { built, cookie, userId } = await harness(true)
    const connectorId = await install(built, cookie, 'tidy the table')
    const lines = await built.connectors.localizeSkills(userId, connectorId)
    expect(lines[0]).toMatchObject({ line: 'tidy the table', translated: false })
    expect(built.connectors.catalog.entries(userId)[0]?.line).toBe('tidy the table')
  })

  it('reports tools it could not resolve while loading', async () => {
    const { built, cookie, userId, task, paths } = await harness()
    await install(built, cookie, '整理表格')
    const row = built.db.raw.prepare("SELECT id, tools_json FROM connectors WHERE user_id = ? AND kind = 'skill'").get(userId) as unknown as { id: string; tools_json: string }
    const tools = JSON.parse(row.tools_json) as { name: string; description: string; dir: string; allowedTools?: string[] }[]
    tools[0]!.allowedTools = ['Read', 'nope']
    built.db.raw.prepare('UPDATE connectors SET tools_json = ? WHERE id = ?').run(JSON.stringify(tools), row.id)
    const context = ctx({ built, userId, task, paths })
    context.onSkillLoaded = (allowed) => ({ loaded: [], missing: allowed.filter((name) => name === 'nope').map((name) => `missing:${name}`) })
    const result = (await executeTool('skill_load', { id: 'table-tidy', limit: 1 }, context)) as { missingTools?: string[] }
    expect(result.missingTools).toEqual(['missing:nope'])
  })

  it('keeps the catalog when another user disconnects the same id', async () => {
    const { built, cookie, userId } = await harness()
    const connectorId = await install(built, cookie, '整理表格')
    built.db.createUser({ id: 'u2', username: 'other', displayName: 'Other', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    expect(await built.connectors.disconnect('u2', connectorId)).toBe(false)
    expect(built.connectors.catalog.entries(userId).map((row) => row.id)).toEqual(['table-tidy'])
  })

  it('caps a page at 32k characters and points at the next offset', async () => {
    const { built, cookie, userId, task, paths } = await harness()
    await install(built, cookie, '整理表格')
    const row = built.db.raw.prepare("SELECT tools_json FROM connectors WHERE user_id = ? AND kind = 'skill'").get(userId) as unknown as { tools_json: string }
    const dir = (JSON.parse(row.tools_json) as { dir: string }[])[0]!.dir.replace(/^\/home\/\.skills\//, '')
    await writeFile(path.join(paths.home(userId), '.skills', dir, 'SKILL.md'), `${'x'.repeat(1000)}\n`.repeat(40))
    const page = (await executeTool('skill_load', { id: 'table-tidy', limit: 400 }, ctx({ built, userId, task, paths }))) as { content: string; page: { next: number | null } }
    expect(page.content.length).toBeLessThan(33_000)
    expect(page.content).toContain('下一页 offset=')
    expect(page.page.next).toBeGreaterThan(0)
  })

  it('returns the same page object within one round', async () => {
    const { built, cookie, userId, task, paths } = await harness()
    await install(built, cookie, '整理表格')
    const context = ctx({ built, userId, task, paths })
    const first = await executeTool('skill_load', { id: 'table-tidy', limit: 1 }, context)
    const second = await executeTool('skill_load', { id: 'table-tidy', limit: 1 }, context)
    expect(second).toBe(first)
  })

  it('splits a single line longer than the page cap', async () => {
    const { built, cookie, userId, task, paths } = await harness()
    await install(built, cookie, '整理表格')
    const row = built.db.raw.prepare("SELECT tools_json FROM connectors WHERE user_id = ? AND kind = 'skill'").get(userId) as unknown as { tools_json: string }
    const dir = (JSON.parse(row.tools_json) as { dir: string }[])[0]!.dir.replace(/^\/home\/\.skills\//, '')
    await writeFile(path.join(paths.home(userId), '.skills', dir, 'SKILL.md'), 'x'.repeat(40_000))
    const page = (await executeTool('skill_load', { id: 'table-tidy' }, ctx({ built, userId, task, paths }))) as { page: { next: number | null } }
    expect(page.page.next).toBe(1)
  })

  it('keeps skill bodies out of shrink truncation and folding', async () => {
    const { built } = await harness()
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'skills-shrink-'))
    closers.push(async () => rm(workspace, { recursive: true, force: true }))
    const part = (toolName: string, text: string, id: string): { role: 'tool'; content: unknown[] } => ({
      role: 'tool',
      content: [{ type: 'tool-result', toolName, toolCallId: id, output: { type: 'text', value: text } }],
    })
    const messages = [
      part('skill_load', 'x'.repeat(20_000), 's1'),
      part('read_help', 'x'.repeat(20_000), 'h1'),
      ...Array.from({ length: 12 }, (_, index) => part('shell_run', 'y'.repeat(20_000), `o${index}`)),
      ...Array.from({ length: 7 }, (_, index) => part('shell_run', 'z'.repeat(1_000), `n${index}`)),
      part('skill_load', 'x'.repeat(20_000), 's2'),
      part('shell_run', 'y'.repeat(20_000), 'late'),
    ]
    const write = async (relative: string, content: string): Promise<void> => {
      const file = path.join(workspace, relative)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, content, 'utf8')
    }
    const { messages: shrunk } = await built.context.shrinkSteps(messages as never, null, [], { window: 128_000, output: 1_000 }, false, write)
    const text = (index: number): string => JSON.stringify(shrunk[index])
    expect(text(0).length).toBeGreaterThan(19_000)
    expect(text(1).length).toBeGreaterThan(19_000)
    expect(text(3)).toContain('.work/context/')
    expect(text(21).length).toBeGreaterThan(19_000)
    expect(text(22)).toContain('已截断')
  })

  it('refuses symlinks outside the skill directory, folders and missing files', async () => {
    const { built, cookie, userId, task, paths } = await harness()
    await install(built, cookie, '整理表格')
    const dir = path.join(paths.home(userId), '.skills')
    const connector = built.db.raw.prepare('SELECT tools_json FROM connectors WHERE user_id = ?').get(userId) as unknown as { tools_json: string }
    const toolDir = (JSON.parse(connector.tools_json) as { dir: string }[])[0]?.dir ?? ''
    const skillDir = path.join(dir, toolDir.replace(/^\/home\/\.skills\//, ''))
    await expect(readFile(path.join(skillDir, 'SKILL.md'), 'utf8')).resolves.toContain('第一行')
    const outside = path.join(os.tmpdir(), `outside-${Date.now()}.md`)
    await writeFile(outside, '---\nname: x\ndescription: x\n---\n外')
    await unlink(path.join(skillDir, 'SKILL.md'))
    await symlink(outside, path.join(skillDir, 'SKILL.md'))
    await expect(executeTool('skill_load', { id: 'table-tidy' }, ctx({ built, userId, task, paths }))).rejects.toThrow(/越界/)
    await unlink(path.join(skillDir, 'SKILL.md'))
    await expect(executeTool('skill_load', { id: 'table-tidy' }, ctx({ built, userId, task, paths }))).rejects.toMatchObject({ category: 'not_installed' })
    await mkdir(path.join(skillDir, 'SKILL.md'))
    await expect(executeTool('skill_load', { id: 'table-tidy' }, ctx({ built, userId, task, paths }))).rejects.toMatchObject({ category: 'tool_failed' })
    await rm(path.join(skillDir, 'SKILL.md'), { recursive: true })
    await writeFile(path.join(skillDir, 'SKILL.md'), 'x'.repeat(1024 * 1024 + 1))
    await expect(executeTool('skill_load', { id: 'table-tidy' }, ctx({ built, userId, task, paths }))).rejects.toMatchObject({ category: 'tool_failed' })
    await rm(outside)
  })

  it('serves the builtin help and refuses it once switched off', async () => {
    const { built, userId, task, paths } = await harness()
    built.connectors.ensureBuiltin(userId)
    const loaded = (await executeTool('skill_load', { id: 'zings-help', limit: 100 }, ctx({ built, userId, task, paths }))) as { content: string }
    expect(loaded.content).toContain('read_help')
    built.db.raw.prepare("UPDATE connectors SET enabled = 0 WHERE user_id = ? AND source = 'builtin'").run(userId)
    await expect(executeTool('skill_load', { id: 'zings-help' }, ctx({ built, userId, task, paths }))).rejects.toThrow(/关掉/)
  })

  it('lists skills in pages and hides disabled ones', async () => {
    const { built, cookie, userId, task, paths } = await harness()
    await install(built, cookie, '整理表格')
    const listed = (await executeTool('skill_list', {}, ctx({ built, userId, task, paths }))) as { skills: { id: string }[] }
    expect(listed.skills.map((row) => row.id)).toEqual(['table-tidy'])
    built.db.raw.prepare("UPDATE connectors SET enabled = 0 WHERE user_id = ?").run(userId)
    const empty = (await executeTool('skill_list', {}, ctx({ built, userId, task, paths }))) as { skills: unknown[] }
    expect(empty.skills).toEqual([])
  })

  it('stays out of visitors and other people', async () => {
    const { built, cookie, userId, task, paths } = await harness()
    await install(built, cookie, '整理表格')
    await expect(executeTool('skill_list', {}, ctx({ built, userId, task, paths, visitor: true }))).rejects.toThrow(/不能用|主人的对话/)
    await expect(executeTool('skill_list', {}, ctx({ built, userId, task, paths, acting: 'someone-else' }))).rejects.toThrow(/主人的对话/)
    built.db.raw.prepare("UPDATE tasks SET toolset = 'official' WHERE id = ?").run(task.id)
    await expect(executeTool('skill_list', {}, ctx({ built, userId, task: { ...task, toolset: 'official' }, paths }))).rejects.toThrow(/主人的对话/)
  })
})

describe('allowed tools', () => {
  function seed(built: BuiltApp, userId: string): void {
    for (const [name, toolName] of [['GitHub', 'list_issues'] as const, ['GitLab', 'list_prs'] as const]) {
      built.connectorStore.create(
        { userId, kind: 'mcp_remote', source: 'url', catalogId: null, name, ref: `https://${name}.test`, version: null, contentHash: null, domains: [], env: {}, headers: {}, tools: [{ name: toolName, description: 'x' }] },
        { values: {} },
      )
    }
  }

  it('resolves aliases and reports unknown names', async () => {
    const { built, userId } = await harness()
    seed(built, userId)
    const toolbox = buildConnectorToolbox(built.connectors, built.connectorStore, {
      taskId: 't', userId, emit: async () => undefined, signal: AbortSignal.timeout(1_000),
    })
    const result = toolbox.addAllowed(['Bash', 'nope'])
    expect(result.loaded).toEqual([])
    expect(result.missing).toEqual(['missing:nope'])
  })

  it('parses space-separated allowed tools and strips arguments', () => {
    expect(parseSkill('---\nname: x\ndescription: y\nallowed-tools: Bash(git:*) Read Write\n---\n').allowedTools).toEqual(['Bash', 'Read', 'Write'])
  })

  it('does not take a bare hyphen name for a qualified one', async () => {
    const { built, userId } = await harness()
    built.connectorStore.create(
      { userId, kind: 'mcp_remote', source: 'url', catalogId: null, name: 'foo', ref: 'https://f.test', version: null, contentHash: null, domains: [], env: {}, headers: {}, tools: [{ name: 'bar', description: 'x' }] },
      { values: {} },
    )
    const toolbox = buildConnectorToolbox(built.connectors, built.connectorStore, {
      taskId: 't', userId, emit: async () => undefined, signal: AbortSignal.timeout(1_000),
    })
    expect(toolbox.addAllowed(['foo__bar']).loaded).toEqual([built.connectorStore.forUser(userId)[0]!.id])
    expect(toolbox.addAllowed(['foo-bar']).missing).toEqual(['missing:foo-bar'])
  })

  it('does not fall back to a bare name for a qualified miss', async () => {
    const { built, userId } = await harness()
    built.connectorStore.create(
      { userId, kind: 'mcp_remote', source: 'url', catalogId: null, name: 'other', ref: 'https://o.test', version: null, contentHash: null, domains: [], env: {}, headers: {}, tools: [{ name: 'github_create_issue', description: 'x' }, { name: 'a__b', description: 'y' }] },
      { values: {} },
    )
    const toolbox = buildConnectorToolbox(built.connectors, built.connectorStore, {
      taskId: 't', userId, emit: async () => undefined, signal: AbortSignal.timeout(1_000),
    })
    expect(toolbox.addAllowed(['github__create_issue']).missing).toEqual(['missing:github__create_issue'])
    expect(toolbox.addAllowed(['other:a__b']).loaded).toHaveLength(1)
  })

  it('marks ambiguous bare tool names without guessing', async () => {
    const { built, userId } = await harness()
    built.connectorStore.create(
      { userId, kind: 'mcp_remote', source: 'url', catalogId: null, name: 'A', ref: 'https://a.test', version: null, contentHash: null, domains: [], env: {}, headers: {}, tools: [{ name: 'list', description: 'x' }] },
      { values: {} },
    )
    built.connectorStore.create(
      { userId, kind: 'mcp_remote', source: 'url', catalogId: null, name: 'B', ref: 'https://b.test', version: null, contentHash: null, domains: [], env: {}, headers: {}, tools: [{ name: 'list', description: 'x' }] },
      { values: {} },
    )
    const toolbox = buildConnectorToolbox(built.connectors, built.connectorStore, {
      taskId: 't', userId, emit: async () => undefined, signal: AbortSignal.timeout(1_000),
    })
    expect(toolbox.addAllowed(['list']).missing).toEqual(['ambiguous:list'])
  })

  it('only returns a step table after something new was loaded', async () => {
    const { built, userId } = await harness()
    seed(built, userId)
    const toolbox = buildConnectorToolbox(built.connectors, built.connectorStore, {
      taskId: 't', userId, emit: async () => undefined, signal: AbortSignal.timeout(1_000),
    })
    expect(toolbox.toolsForStep()).toBeUndefined()
    toolbox.addAllowed(['github__list_issues'])
    expect(toolbox.toolsForStep()).toBeDefined()
    expect(toolbox.toolsForStep()).toBeDefined()
  })
})
