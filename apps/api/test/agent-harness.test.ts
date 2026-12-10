import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildTools } from '../src/agent.js'
import { ReadMemo } from '../src/read-memo.js'
import { SelfCheck, stepNotice } from '../src/self-check.js'
import { imageMessage, pruneImages, type ToolImage } from '../src/tool-images.js'
import type { ToolContext } from '../src/tools.js'

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function context(extra: Partial<ToolContext> = {}): ToolContext {
  return {
    taskId: 't1',
    userId: 'u1',
    timezone: 'Asia/Shanghai',
    config: { toolTimeoutMs: 30_000 },
    paths: { resolveReal: async (_u: string, _t: string, target: string) => target, writeBuffer: async () => 0, write: async (_u: string, _t: string, target: string, text: string) => writeFile(target, text).then(() => text.length) },
    exec: {},
    preview: {},
    signal: new AbortController().signal,
    reads: new ReadMemo(),
    publish: async () => undefined,
    plan: { replace: async () => [], update: async () => undefined },
    ask: async () => undefined,
    remember: async () => undefined,
    finish: async () => undefined,
    ...extra,
  } as unknown as ToolContext
}

async function run(name: string, args: Record<string, unknown>, ctx: ToolContext) {
  const tools = buildTools(ctx, async () => undefined, ctx.signal)
  return (tools[name]!.execute as (a: Record<string, unknown>, o: { toolCallId: string }) => Promise<unknown>)(args, { toolCallId: 'c1' })
}

describe('tool images', () => {
  it('hands a screenshot to the model as an image and keeps tool text only', async () => {
    const images: ToolImage[] = []
    const ctx = context({
      exec: { browserAction: async () => ({ png: PNG, url: 'http://x/' }) } as unknown as ToolContext['exec'],
      seeImage: async () => true,
      onImage: (image) => images.push(image),
    })
    const result = (await run('browser_screenshot', { name: 'desk' }, ctx)) as Record<string, unknown>
    expect(result.image).toBeUndefined()
    expect(String(result.path)).toContain('desk.jpg')
    expect(images).toHaveLength(1)
    expect(images[0]?.mime).toBe('image/jpeg')
  })

  it('says so when the model cannot see', async () => {
    const ctx = context({
      exec: { browserAction: async () => ({ png: PNG, url: 'http://x/' }) } as unknown as ToolContext['exec'],
      seeImage: async () => false,
    })
    const result = (await run('browser_screenshot', {}, ctx)) as Record<string, unknown>
    expect(result.category).toBe('vision_unavailable')
    expect(result.image).toBeUndefined()
  })

  it.each(['shell_run', 'python_run'])('%s forgets a memo entry when it may have written the file', async (name) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'harness-write-'))
    dirs.push(dir)
    const file = path.join(dir, 'note.txt')
    await writeFile(file, 'before\n')
    const ctx = context({
      config: { toolTimeoutMs: 30_000, pythonPath: 'python3' } as never,
      exec: { run: async () => {
        await writeFile(file, 'after\n')
        return { exitCode: 0, timedOut: false, stdout: '', stderr: '', mode: 'local' }
      } } as unknown as ToolContext['exec'],
    })
    await run('file_read', { path: file }, ctx)
    await run(name, name === 'shell_run' ? { command: 'x' } : { code: 'x' }, ctx)
    const again = (await run('file_read', { path: file }, ctx)) as { unchanged?: boolean; text: string }
    expect(again.unchanged).toBeUndefined()
    expect(again.text).toContain('after')
  })

  it('calls the display hook once after a tool succeeds, not after failure or a guard stop', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'harness-display-'))
    dirs.push(dir)
    const file = path.join(dir, 'note.txt')
    const display = vi.fn()
    const ctx = context({ displayHook: display })
    await run('file_write', { path: file, content: 'hi' }, ctx)
    expect(display).toHaveBeenCalledOnce()
    expect(display).toHaveBeenCalledWith('file_write', expect.objectContaining({ path: file }))
    await expect(run('file_read', { path: path.join(dir, 'missing.txt') }, ctx)).rejects.toThrow()
    expect(display).toHaveBeenCalledOnce()
    const guarded = context({ displayHook: display, guard: () => 'stop' })
    await run('file_write', { path: file, content: 'x' }, guarded)
    expect(display).toHaveBeenCalledOnce()
  })

  it('returns one line when the same whole file is read again', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'harness-memo-'))
    dirs.push(dir)
    const file = path.join(dir, 'note.txt')
    await writeFile(file, 'hello\nworld\n')
    const ctx = context()
    const first = (await run('file_read', { path: file }, ctx)) as { text: string }
    expect(first.text).toContain('world')
    const again = (await run('file_read', { path: file }, ctx)) as { unchanged?: boolean; text: string }
    expect(again.unchanged).toBe(true)
    expect(again.text.split('\n')).toHaveLength(1)
    await run('file_write', { path: file, content: 'changed\n' }, ctx)
    const changed = (await run('file_read', { path: file }, ctx)) as { unchanged?: boolean; text: string }
    expect(changed.unchanged).toBeUndefined()
    expect(changed.text).toContain('changed')
    const partial = (await run('file_read', { path: file, offset: 1, limit: 1 }, ctx)) as { unchanged?: boolean }
    expect(partial.unchanged).toBeUndefined()
  })

  it('reads an image file as an image and refuses binary as text', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'harness-read-'))
    dirs.push(dir)
    const png = path.join(dir, 'a.png')
    await writeFile(png, Buffer.from(PNG, 'base64'))
    const binary = path.join(dir, 'a.bin')
    await writeFile(binary, Buffer.from([0, 1, 2, 0, 255]))
    const images: ToolImage[] = []
    const ctx = context({ seeImage: async () => true, onImage: (image) => images.push(image) })
    await run('file_read', { path: png }, ctx)
    expect(images[0]?.mime).toBe('image/jpeg')
    const bad = await run('file_read', { path: binary }, ctx).then(() => null, (error: { category?: string }) => error)
    expect(bad?.category).toBe('invalid_input')
  })
})

describe('context helpers', () => {
  it('keeps only the newest two images', () => {
    const one: ToolImage = { label: '1', mime: 'image/jpeg', data: new Uint8Array([1]) }
    const messages = [1, 2, 3, 4, 5].map((n) => imageMessage({ ...one, label: String(n) }))
    pruneImages(messages)
    expect(messages[0]?.content).toContain('1')
    expect(Array.isArray(messages[0]?.content)).toBe(false)
    expect(messages[1]?.content).toContain('2')
    expect(Array.isArray(messages[1]?.content)).toBe(false)
    expect(messages[2]?.content).toContain('3')
    expect(Array.isArray(messages[2]?.content)).toBe(false)
    expect(Array.isArray(messages[3]?.content)).toBe(true)
    expect(Array.isArray(messages[4]?.content)).toBe(true)
  })

  it('blocks a third self-check round', () => {
    const check = new SelfCheck()
    check.published()
    expect(check.guard('browser_open')).toBeNull()
    expect(check.guard('browser_open')).toBeNull()
    expect(check.guard('browser_open')).not.toBeNull()
    check.published()
    expect(check.guard('browser_open')).not.toBeNull()
    expect(check.guard('browser_screenshot')).toBeNull()
    expect(check.guard('browser_screenshot')).toBeNull()
    expect(check.guard('browser_screenshot')).not.toBeNull()
  })

  it('warns with 20 steps left', () => {
    expect(stepNotice(21)).toBeNull()
    expect(stepNotice(0)).toBeNull()
    expect(stepNotice(20)).toContain('20')
  })
})
