import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { MAX_ROUND_PUBLISHES, PUBLISH_LIMIT_MESSAGE } from '../src/preview.js'
import { executeTool, type ToolContext } from '../src/tools.js'
import { admin, harness as build } from './mint-helpers.js'

const built = await build()
afterAll(async () => { await built.app.close() })

const owner = await admin(built)
const ownerId = built.db.userByUsername('admin')!.id

async function setup() {
  const taskId = crypto.randomUUID()
  built.db.createTask({ id: taskId, userId: ownerId, kind: 'side', title: '页面', prompt: '', status: 'running' })
  const dir = built.tasks.deps.paths.task(ownerId, taskId)
  await mkdir(path.join(dir, 'public'), { recursive: true })
  return { taskId, dir }
}


function context(taskId: string, roundId: string): ToolContext {
  return {
    taskId, userId: ownerId, roundId, db: built.db, paths: built.tasks.deps.paths,
    signal: new AbortController().signal, config: { previewAgentOrigin: 'http://preview.test' },
    preview: built.preview, publishedFiles: new Set<string>(), publish: async () => undefined,
  } as unknown as ToolContext
}

const writeTitled = (dir: string, title: string, body: string) => writeFile(path.join(dir, 'public', 'index.html'), `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`)
const write = (dir: string, body: string) => writeFile(path.join(dir, 'public', 'index.html'), `<!doctype html><html><head><title>页面</title></head><body>${body}</body></html>`)

describe('page versions', () => {
  it('dedupes identical content and keeps one draft per round', async () => {
    const { taskId, dir } = await setup()
    const round = crypto.randomUUID()
    built.db.createRound(round, taskId)
    await write(dir, '一')
    const first = await built.preview.publishNew(ownerId, taskId, round)
    const same = await built.preview.publish(ownerId, taskId, first.page.id, round)
    expect(same.version).toBe(first.version)
    expect(same.deduped).toBe(true)
    await write(dir, '二')
    const changed = await built.preview.publish(ownerId, taskId, first.page.id, round)
    expect(changed.version).toBe(first.version)
    expect(built.db.pageVersions(first.page.id).filter((row) => row.status === 'draft')).toHaveLength(1)
    expect(built.db.formalPageVersions(first.page.id)).toHaveLength(0)
  })

  it('refuses the sixth changed publish beyond the per-round cap with the handoff line', async () => {
    const { taskId, dir } = await setup()
    const round = crypto.randomUUID()
    built.db.createRound(round, taskId)
    let first
    for (let i = 1; i <= MAX_ROUND_PUBLISHES; i++) {
      await write(dir, `改 ${i}`)
      first = first ? await built.preview.publish(ownerId, taskId, first.page.id, round) : await built.preview.publishNew(ownerId, taskId, round)
    }
    await write(dir, '第六次')
    await expect(built.preview.publish(ownerId, taskId, first!.page.id, round)).rejects.toThrow(PUBLISH_LIMIT_MESSAGE)
  })

  it('finalizes on round end, rejects late versions and starts a new version next round', async () => {
    const { taskId, dir } = await setup()
    const round = crypto.randomUUID()
    built.db.createRound(round, taskId)
    await write(dir, '一')
    const first = await built.preview.publishNew(ownerId, taskId, round)
    expect(first.version).toBe(1)
    built.db.finishRound(round, 'done')
    expect(built.db.pageVersion(first.page.id, 1)?.status).toBe('final')
    const sealedFile = path.join(built.config.artifactsDir, 'pages', first.page.id, 'v1', 'index.html')
    const sealedHtml = await readFile(sealedFile, 'utf8')
    const sealedHash = built.db.pageVersion(first.page.id, 1)!.content_hash
    await write(dir, '迟到')
    const late = await built.preview.publish(ownerId, taskId, first.page.id, round)
    expect(late.version).toBe(1)
    expect(late.deduped).toBe(true)
    expect(built.db.page(first.page.id)!.current_version).toBe(1)
    expect(await readFile(sealedFile, 'utf8')).toBe(sealedHtml)
    expect(built.db.pageVersion(first.page.id, 1)!.content_hash).toBe(sealedHash)
    const nextRound = crypto.randomUUID()
    built.db.createRound(nextRound, taskId)
    await write(dir, '下一轮')
    const next = await built.preview.publish(ownerId, taskId, first.page.id, nextRound)
    expect(next.version).toBe(2)
    await write(dir, '更晚的迟到')
    const later = await built.preview.publish(ownerId, taskId, first.page.id, round)
    expect(later.version).toBe(1)
    expect(await readFile(sealedFile, 'utf8')).toBe(sealedHtml)
    expect(built.db.pageVersion(first.page.id, 1)!.content_hash).toBe(sealedHash)
    expect(built.db.page(first.page.id)!.current_version).toBe(2)
    const pages = built.db.pagesOwned(ownerId).filter((row) => row.task_id === taskId).length
    await expect(built.preview.publishNew(ownerId, taskId, round)).rejects.toThrow()
    expect(built.db.pagesOwned(ownerId).filter((row) => row.task_id === taskId)).toHaveLength(pages)
  })

  it('creates a separate page for unrelated work and updates only an explicit id', async () => {
    const first = await setup()
    const round = crypto.randomUUID()
    built.db.createRound(round, first.taskId)
    await write(first.dir, '数独')
    const sudoku = await built.preview.publishNew(ownerId, first.taskId, round)
    const early = await built.preview.publishNew(ownerId, first.taskId, round)
    expect(early.page.id).toBe(sudoku.page.id)
    await write(first.dir, '无关的新东西')
    const other = await built.preview.publishNew(ownerId, first.taskId, round)
    expect(other.page.id).not.toBe(sudoku.page.id)
    expect(built.db.pagesOwned(ownerId).filter((row) => row.task_id === first.taskId)).toHaveLength(2)
    const sudokuBefore = sudoku.page.current_version
    await write(first.dir, '只改数独')
    const updated = await built.preview.publish(ownerId, first.taskId, sudoku.page.id, round)
    expect(updated.page.id).toBe(sudoku.page.id)
    expect(updated.version).toBe(sudokuBefore)
    expect(built.db.page(other.page.id)!.current_version).toBe(other.version)
    await expect(built.preview.publish(ownerId, first.taskId, 'missing-page', round)).rejects.toMatchObject({ code: 'not_found' })
  })

  it('lists only final or current draft versions and appends restores', async () => {
    const { taskId, dir } = await setup()
    const firstRound = crypto.randomUUID()
    built.db.createRound(firstRound, taskId)
    await write(dir, '一')
    const one = await built.preview.publishNew(ownerId, taskId, firstRound)
    built.db.finishRound(firstRound, 'done')
    const secondRound = crypto.randomUUID()
    built.db.createRound(secondRound, taskId)
    await write(dir, '二')
    const two = await built.preview.publish(ownerId, taskId, one.page.id, secondRound)
    const page = built.app.inject({ method: 'GET', url: `/api/pages/${one.page.id}`, headers: { cookie: owner } }).then((res) => res.json())
    const detail = await page as { page: { versions: { version: number; draft?: boolean }[] } }
    expect(detail.page.versions.map((row) => row.version)).toEqual([2, 1])
    expect(detail.page.versions[0]?.draft).toBe(true)
    built.db.finishRound(secondRound, 'done')
    const restored = await built.preview.restore(built.db.page(one.page.id)!, 1)
    expect(restored.version).toBe(3)
    expect(built.db.pageVersion(one.page.id, 3)).toMatchObject({ kind: 'restore', restored_from: 1, status: 'final' })
    expect(two.version).toBe(2)
  })

  it('updates this round draft without confirmation but asks before another round page', async () => {
    const { taskId, dir } = await setup()
    const round = crypto.randomUUID()
    built.db.createRound(round, taskId)
    await write(dir, '球')
    const ctx = context(taskId, round)
    const made = (await executeTool('preview_new', {}, ctx)) as { pageId: string }
    expect(built.db.pageVersion(made.pageId, 1)?.status).toBe('draft')

    await write(dir, '数独')
    const sameRound = (await executeTool('preview_update', { page_id: made.pageId }, ctx)) as { pageId: string; version: number; path: string }
    expect(sameRound).toMatchObject({ pageId: made.pageId, version: 1, path: '/index.html' })

    built.db.finishRound(round, 'done')
    const nextRound = crypto.randomUUID()
    built.db.createRound(nextRound, taskId)
    const next = context(taskId, nextRound)
    await write(dir, '下一轮改数独')
    await expect(executeTool('preview_update', { page_id: made.pageId }, next)).rejects.toThrow(/先确认/)
    const confirmed = (await executeTool('preview_update', { page_id: made.pageId, confirmed: true }, next)) as { version: number }
    expect(confirmed.version).toBe(2)
  })

  it('counts same-round self-check updates through the tool cap', async () => {
    const { taskId, dir } = await setup()
    const round = crypto.randomUUID()
    built.db.createRound(round, taskId)
    await write(dir, '第一版')
    const ctx = context(taskId, round)
    const made = (await executeTool('preview_new', {}, ctx)) as { pageId: string }
    for (let i = 1; i < MAX_ROUND_PUBLISHES; i++) {
      await write(dir, `自检 ${i}`)
      await executeTool('preview_update', { page_id: made.pageId }, ctx)
    }
    await write(dir, '第六次')
    await expect(executeTool('preview_update', { page_id: made.pageId }, ctx)).rejects.toThrow(PUBLISH_LIMIT_MESSAGE)
  })

  it('manual saves dedupe but still create a version only when content changes', async () => {
    const { taskId, dir } = await setup()
    await write(dir, '手工')
    await writeFile(path.join(dir, 'public', '.artifact.json'), JSON.stringify({ capabilities: { artifact: {} } }))
    const page = await built.preview.publishNew(ownerId, taskId)
    const body = (html: string) => ({ html, version: page.version })
    const same = await built.app.inject({ method: 'POST', url: `/api/pages/${page.page.id}/publish`, headers: { cookie: owner }, payload: body('<!doctype html><html><head><title>页面</title></head><body>手工</body></html>') })
    expect(same.statusCode, same.body).toBe(200)
    expect(same.json().version).toBe(String(page.version))
    const next = await built.app.inject({ method: 'POST', url: `/api/pages/${page.page.id}/publish`, headers: { cookie: owner }, payload: body('<!doctype html><html><head><title>页面</title></head><body>手工改</body></html>') })
    expect(next.statusCode, next.body).toBe(200)
    expect(next.json().version).toBe(String(page.version + 1))
    expect(built.db.formalPageVersions(page.page.id).map((row) => row.kind)).toEqual(['manual', 'manual'])
  })
  it('removes the shell page when preview_new cannot publish', async () => {
    const { taskId, dir } = await setup()
    const round = crypto.randomUUID()
    built.db.createRound(round, taskId)
    await write(dir, '坏清单')
    await writeFile(path.join(dir, 'public', '.artifact.json'), '{ nope')
    await expect(built.preview.publishNew(ownerId, taskId, round)).rejects.toMatchObject({ code: 'invalid_input' })
    expect(built.db.pagesByTask(taskId)).toHaveLength(0)
  })

  it('re-signs page links without publishing a version', async () => {
    const { taskId, dir } = await setup()
    const round = crypto.randomUUID()
    built.db.createRound(round, taskId)
    await write(dir, '封好的')
    const page = await built.preview.publishNew(ownerId, taskId, round)
    built.db.finishRound(round, 'done')
    const before = built.db.pageVersion(page.page.id, 1)!
    await write(dir, '还没发布的新内容')
    const signed = await built.app.inject({ method: 'POST', url: `/api/pages/${page.page.id}/preview`, headers: { cookie: owner }, payload: { file: '/index.html' } })
    expect(signed.statusCode, signed.body).toBe(200)
    expect(signed.json().url).toContain('/p/')
    expect(built.db.page(page.page.id)!.current_version).toBe(1)
    expect(built.db.pageVersion(page.page.id, 1)!.content_hash).toBe(before.content_hash)
  })

  it('does not add a page when preview_new republishes identical content', async () => {
    const { taskId, dir } = await setup()
    const firstRound = crypto.randomUUID()
    built.db.createRound(firstRound, taskId)
    await write(dir, '数独')
    const sudoku = await built.preview.publishNew(ownerId, taskId, firstRound)
    built.db.finishRound(firstRound, 'done')

    const secondRound = crypto.randomUUID()
    built.db.createRound(secondRound, taskId)
    const kinds: string[] = []
    let published = 0
    const ctx = {
      ...context(taskId, secondRound),
      publish: async (kind: string) => { kinds.push(kind) },
      onPublished: () => { published++ },
    }
    const same = await executeTool('preview_new', {}, ctx) as { pageId: string; version: number }
    expect(same.pageId).toBe(sudoku.page.id)
    expect(same.version).toBe(1)
    expect(kinds).not.toContain('preview.ready')
    expect(published).toBe(0)
    expect(built.db.pagesByTask(taskId)).toHaveLength(1)
  })

  it('creates one page for concurrent identical preview_new calls', async () => {
    const { taskId, dir } = await setup()
    const round = crypto.randomUUID()
    built.db.createRound(round, taskId)
    await write(dir, '同内容')
    const [a, b] = await Promise.all([
      built.preview.publishNew(ownerId, taskId, round),
      built.preview.publishNew(ownerId, taskId, round),
    ])
    expect(a.page.id).toBe(b.page.id)
    expect(built.db.pagesByTask(taskId)).toHaveLength(1)
    expect(built.db.pageVersions(a.page.id)).toHaveLength(1)
  })

  it('creates a new page when edited old content is previewed first in a new round', async () => {
    const { taskId, dir } = await setup()
    const firstRound = crypto.randomUUID()
    built.db.createRound(firstRound, taskId)
    await writeTitled(dir, '数独', '一')
    const sudoku = await built.preview.publishNew(ownerId, taskId, firstRound)
    built.db.finishRound(firstRound, 'done')

    const secondRound = crypto.randomUUID()
    built.db.createRound(secondRound, taskId)
    await writeTitled(dir, '数独', '一改')
    const edited = await built.preview.publishNew(ownerId, taskId, secondRound)
    expect(edited.page.id).not.toBe(sudoku.page.id)
    expect(edited.version).toBe(1)
    expect(built.db.page(sudoku.page.id)!.current_version).toBe(1)
    expect(built.db.pagesByTask(taskId)).toHaveLength(2)

    await writeTitled(dir, '番茄钟', '二')
    const tomato = await built.preview.publishNew(ownerId, taskId, secondRound)
    expect(tomato.page.id).not.toBe(edited.page.id)
    expect(built.db.pagesByTask(taskId)).toHaveLength(3)
  })

  it('refuses an ambiguous task preview and honours an explicit page', async () => {
    const { taskId, dir } = await setup()
    const round = crypto.randomUUID()
    built.db.createRound(round, taskId)
    await write(dir, '数独')
    const first = await built.preview.publishNew(ownerId, taskId, round)
    await write(dir, '番茄钟')
    const second = await built.preview.publishNew(ownerId, taskId, round)
    const ambiguous = await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/preview`, headers: { cookie: owner }, payload: {} })
    expect(ambiguous.statusCode, ambiguous.body).toBe(409)
    expect(ambiguous.body).toContain('pageId')
    const signed = await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/preview`, headers: { cookie: owner }, payload: { pageId: second.page.id } })
    expect(signed.statusCode, signed.body).toBe(200)
    expect(built.db.page(first.page.id)!.current_version).toBe(first.version)
  })
})
