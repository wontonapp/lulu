import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { SkillCatalog } from '../src/skills/catalog.js'
import { MAIN_SYSTEM } from '../src/prompt.js'
import type { TaskRow } from '../src/db.js'
import { Paths } from '../src/paths.js'

const apps: BuiltApp[] = []
const dirs: string[] = []
const servers: http.Server[] = []

interface Seen {
  systems: string[]
  tools: string[][]
}

function chunk(delta: Record<string, unknown>, finish: string | null = null): string {
  return `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 't', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
}

async function fakeModel(): Promise<{ baseUrl: string; seen: Seen }> {
  const seen: Seen = { systems: [], tools: [] }
  const server = http.createServer((request, response) => {
    let body = ''
    request.on('data', (part) => {
      body += part
    })
    request.on('end', () => {
      const parsed = JSON.parse(body || '{}') as { messages?: { role: string; content?: string }[]; tools?: unknown[] }
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      response.flushHeaders()
      if (parsed.tools === undefined) {
        response.write(chunk({ content: '中文说明' }))
        response.write(chunk({}, 'stop'))
        response.end('data: [DONE]\n\n')
        return
      }
      seen.systems.push(parsed.messages?.find((message) => message.role === 'system')?.content ?? '')
      seen.tools.push((parsed.tools as { function?: { name?: string } }[]).map((tool) => tool.function?.name ?? ''))
      response.write(
        chunk({ tool_calls: [{ index: 0, id: 'finish', type: 'function', function: { name: 'task_finish', arguments: JSON.stringify({ summary: '好' }) } }] }),
      )
      response.end('data: [DONE]\n\n')
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no address')
  return { baseUrl: `http://127.0.0.1:${address.port}/v1`, seen }
}

async function harness(baseURL: string, withSkill = true): Promise<{ built: BuiltApp; cookie: string; task: TaskRow; paths: Paths }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-skill-prompt-'))
  dirs.push(dir)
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
      modelBaseUrl: baseURL,
      execUrl: 'http://127.0.0.1:1',
    },
    logger: false,
  })
  await built.app.ready()
  apps.push(built)
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  const cookie = ((Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']) ?? '').split(';')[0] ?? ''
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  const userId = (me.json() as { user: { id: string } }).user.id
  const task = built.db.ensureMainTask(userId)
  const paths = new Paths(built.config)
  if (!withSkill) return { built, cookie, task, paths }
  const connector = built.connectorStore.create(
    { userId, kind: 'skill', source: 'skill_zip', catalogId: null, name: 'table-tidy', ref: '', version: null, contentHash: null, domains: [], env: {}, headers: {}, tools: [{ name: 'table-tidy', description: '整理表格', dir: `/home/.skills/ID/table-tidy` }] },
    { values: {} },
  )
  const root = path.join(paths.home(userId), '.skills', connector.id, 'table-tidy')
  await mkdir(root, { recursive: true })
  await writeFile(path.join(root, 'SKILL.md'), '---\nname: table-tidy\ndescription: 整理表格\n---\n正文')
  built.db.raw.prepare('UPDATE connectors SET tools_json = ? WHERE id = ?').run(JSON.stringify([{ name: 'table-tidy', description: '整理表格', dir: `/home/.skills/${connector.id}/table-tidy` }]), connector.id)
  new SkillCatalog(built.db.raw).install(connector.id, userId, [{ name: 'table-tidy', description: '整理表格' }])
  return { built, cookie, task, paths }
}

async function send(built: BuiltApp, cookie: string, task: TaskRow, text: string): Promise<number> {
  const response = await built.app.inject({ method: 'POST', url: `/api/tasks/${task.id}/messages`, headers: { cookie }, payload: { text } })
  expect(response.statusCode, response.body).toBeLessThan(400)
  await vi.waitFor(
    () => {
      const row = built.db.raw.prepare('SELECT status FROM tasks WHERE id = ?').get(task.id) as unknown as { status: string }
      expect(row.status).not.toBe('running')
    },
    { timeout: 5_000 },
  )
  const row = built.db.raw.prepare("SELECT MAX(seq) AS seq FROM messages WHERE task_id = ? AND role = 'user'").get(task.id) as unknown as { seq: number }
  return row.seq
}

afterEach(async () => {
  for (const app of apps.splice(0)) await app.app.close().catch(() => undefined)
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
  for (const server of servers.splice(0)) await new Promise<void>((resolve) => server.close(() => resolve()))
})

const stable = (text: string): string => text.replace(/现在是[^\n]*/g, '')

describe('skill candidates in the prompt', () => {
  it('keeps system and tools byte-identical across turns and with skills installed', async () => {
    const { baseUrl, seen } = await fakeModel()
    const { built, cookie, task } = await harness(baseUrl)
    await send(built, cookie, task, '你好')
    await send(built, cookie, task, '把表格整理一下')
    await send(built, cookie, task, '晚安')
    expect(new Set(seen.tools.map((tools) => tools.join('\n'))).size).toBe(1)
    expect(new Set(seen.systems.map(stable)).size).toBe(1)

    const plain = await fakeModel()
    const bare = await harness(plain.baseUrl, false)
    await send(bare.built, bare.cookie, bare.task, '你好')
    expect(seen.systems.at(-1)).toBeDefined()
    expect(stable(seen.systems.at(-1)!)).toBe(stable(plain.seen.systems.at(-1)!))
    expect(seen.tools.at(-1)).toEqual(plain.seen.tools.at(-1))
  })

  it('carries the topic over a short follow-up', async () => {
    const { baseUrl } = await fakeModel()
    const { built, cookie, task } = await harness(baseUrl)
    await send(built, cookie, task, '把表格整理一下')
    const seq = await send(built, cookie, task, '好的')
    const row = built.db.raw.prepare('SELECT dynamic FROM messages WHERE task_id = ? AND seq = ?').get(task.id, seq) as unknown as { dynamic: string }
    expect(row.dynamic).not.toBe('')
  })

  it('skips candidates for a heartbeat while keeping the skill tools', async () => {
    const { baseUrl, seen } = await fakeModel()
    const { built, cookie, task } = await harness(baseUrl)
    built.db.raw.prepare('UPDATE tasks SET agent_check = 1 WHERE id = ?').run(task.id)
    await send(built, cookie, task, '把表格整理一下')
    const block = JSON.parse((built.db.raw.prepare('SELECT dynamic FROM messages WHERE task_id = ? AND role = \'user\'').get(task.id) as { dynamic: string }).dynamic) as { skills?: unknown }
    expect(block.skills).toBeUndefined()
    expect(seen.tools.at(-1)).toContain('skill_load')
  })

  it('leaves the platform prefix identical and lists nothing on chat', async () => {
    const { baseUrl, seen } = await fakeModel()
    const { built, cookie, task } = await harness(baseUrl, false)
    await send(built, cookie, task, '你好')
    const system = seen.systems.at(-1) ?? ''
    expect(system.startsWith(MAIN_SYSTEM)).toBe(true)
    expect(seen.tools.at(-1)?.filter((name) => name.startsWith('skill_'))).toEqual(['skill_list', 'skill_load'])
  })

  it('lists a match in the dynamic block and again after compression', async () => {
    const { baseUrl, seen } = await fakeModel()
    const { built, cookie, task } = await harness(baseUrl)
    const firstSeq = await send(built, cookie, task, '把表格整理一下')
    const first = seen.systems.at(-1) ?? ''
    expect(first).not.toContain('## 本轮技能')
    expect(seen.tools.at(-1)?.some((name) => name.startsWith('connector_'))).toBe(false)

    const dynamic = (seq: number): { skills?: { id: string }[] } =>
      JSON.parse((built.db.raw.prepare('SELECT dynamic FROM messages WHERE task_id = ? AND seq = ?').get(task.id, seq) as unknown as { dynamic: string }).dynamic)
    expect(dynamic(firstSeq).skills?.map((row) => row.id)).toContain('table-tidy')

    built.db.saveSummary({ id: 's1', taskId: task.id, userId: task.user_id, text: '摘要', from: 0, to: firstSeq, dataVersion: 0 })
    const thirdSeq = await send(built, cookie, task, '把表格整理一下')
    expect(dynamic(thirdSeq).skills?.map((row) => row.id)).toContain('table-tidy')
  })
})
