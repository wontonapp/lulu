import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { Db } from '../src/db.js'
import { Paths } from '../src/paths.js'
import type { ApiConfig } from '../src/config.js'
import { executeTool, type ToolContext } from '../src/tools.js'

const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

async function harness() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-deliver-'))
  const db = new Db(path.join(dir, 'test.db'))
  closers.push(async () => { db.close(); await rm(dir, { recursive: true, force: true }) })
  db.createUser({ id: 'u1', username: 'u1', displayName: 'u1', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
  db.createTask({ id: 't1', userId: 'u1', kind: 'task', title: '页面', prompt: '做个页面', status: 'running' })
  db.createRound('r1', 't1')
  db.createRound('r2', 't1')
  const paths = new Paths({ storageRoot: dir } as ApiConfig)
  const task = paths.task('u1', 't1')
  await mkdir(path.join(task, 'public'), { recursive: true })
  await writeFile(path.join(task, 'public', 'index.html'), '<title>鹈鹕</title>')
  await writeFile(path.join(task, 'public', 'logo.png'), 'png')
  await writeFile(path.join(task, 'public', 'report.html'), '<p>别的</p>')
  await writeFile(path.join(task, 'report.md'), '# 报告')
  const events: string[] = []
  const ctx = {
    taskId: 't1',
    userId: 'u1',
    roundId: 'r1',
    timezone: 'Asia/Shanghai',
    paths,
    signal: new AbortController().signal,
    config: { previewAgentOrigin: 'http://preview.test' },
    db,
    preview: {
      publishNew: async () => ({ page: { id: 'page-1', title: '鹈鹕' }, version: 1 }),
      publish: async () => ({ page: { id: 'page-1', title: '鹈鹕' }, version: 1 }),
      pageUrl: () => ({ url: 'http://preview.test/p/page-1/grant/index.html', expiresAt: Date.now() + 60_000 }),
    },
    publishedFiles: new Set<string>(),
    deliverablesByFile: new Map<string, string[]>(),
    publish: async (kind: string) => void events.push(kind),
    recordDeliverable: (input: { deliverableId: string; taskId: string; path: string; name: string; size: number; mime: string; bubble?: boolean }) => {
      db.addDeliverable({ id: input.deliverableId, taskId: input.taskId, path: input.path, name: input.name, size: input.size, mime: input.mime })
      if (input.bubble !== false) db.addBubble({ id: `b-${input.deliverableId}`, roundId: 'r1', taskId: 't1', type: 'deliverable', text: input.name, deliverableId: input.deliverableId })
    },
  } as unknown as ToolContext
  return { ctx, db, events }
}

describe('deliver inside a published page', () => {
  it('keeps the entry html and public assets on the page card only', async () => {
    const { ctx, events } = await harness()
    await executeTool('preview_new', {}, ctx)
    const entry = (await executeTool('deliver', { path: 'public/index.html' }, ctx)) as { inPage?: boolean }
    const asset = (await executeTool('deliver', { path: 'public/logo.png', name: '标志' }, ctx)) as { inPage?: boolean }
    expect(entry.inPage).toBe(true)
    expect(asset.inPage).toBe(true)
    expect(events).toEqual(['preview.ready'])
    expect((await executeTool('deliver', { path: 'report.md' }, ctx) as { inPage?: boolean }).inPage).toBeUndefined()
    expect(events).toEqual(['preview.ready', 'deliverable.created'])
  })

  it('deletes real bubbles delivered before the page and emits a removal for each', async () => {
    const { ctx, db, events } = await harness()
    await executeTool('deliver', { path: 'public/index.html' }, ctx)
    await executeTool('deliver', { path: 'public/index.html' }, ctx)
    expect(db.bubbles('r1')).toHaveLength(2)
    await executeTool('preview_new', {}, ctx)
    expect(db.bubbles('r1')).toEqual([])
    expect(events.filter((event) => event === 'message.bubble.removed')).toHaveLength(2)
  })

  it('keeps the delivered entry card when preview reuses the old page', async () => {
    const { ctx, db, events } = await harness()
    ;(ctx.preview.publishNew as unknown as () => Promise<unknown>) = async () => ({ page: { id: 'page-1', title: '旧页' }, version: 1, deduped: true })
    await executeTool('deliver', { path: 'public/index.html' }, ctx)
    await executeTool('preview_new', {}, ctx)
    expect(db.bubbles('r1').map((row) => row.text)).toEqual(['index.html'])
    expect(events).toEqual(['deliverable.created'])
  })

  it('leaves an unrelated public html and another round alone', async () => {
    const { ctx, db, events } = await harness()
    await executeTool('deliver', { path: 'public/report.html' }, ctx)
    const other = (await executeTool('deliver', { path: 'public/index.html' }, ctx)) as { deliverableId: string }
    db.addBubble({ id: 'old', roundId: 'r2', taskId: 't1', type: 'deliverable', text: 'index.html', deliverableId: other.deliverableId })
    await executeTool('preview_new', {}, ctx)
    expect(db.bubbles('r1').map((row) => row.text)).toEqual(['report.html'])
    expect(db.bubbles('r2').map((row) => row.id)).toEqual(['old'])
    expect(events).toEqual(['deliverable.created', 'deliverable.created', 'message.bubble.removed', 'preview.ready'])
  })

  it('still cards a public file when nothing was published', async () => {
    const { ctx, events, db } = await harness()
    const result = (await executeTool('deliver', { path: 'public/index.html' }, ctx)) as { inPage?: boolean }
    expect(result.inPage).toBeUndefined()
    expect(db.bubbles('r1')).toHaveLength(1)
    expect(events).toEqual(['deliverable.created'])
  })
})
