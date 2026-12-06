import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'

import { executeTool, type ToolContext } from '../src/tools.js'

function context(run: Mock): ToolContext {
  return {
    taskId: 't1',
    userId: 'u1',
    timezone: 'Asia/Shanghai',
    config: { pythonPath: 'python3' } as ToolContext['config'],
    paths: { resolveReal: async (_userId: string, _taskId: string, target: string) => target } as unknown as ToolContext['paths'],
    exec: { run } as unknown as ToolContext['exec'],
    preview: {} as ToolContext['preview'],
    signal: new AbortController().signal,
    publish: async () => undefined,
    plan: { replace: async () => undefined, update: async () => undefined },
    ask: async () => undefined,
    remember: async () => undefined,
    finish: async () => undefined,
    recordDeliverable: () => undefined,
  }
}

describe('sandbox timezone', () => {
  it('passes the user timezone to shell and python', async () => {
    const run = vi.fn(async (_options: Record<string, unknown>) => ({ exitCode: 0, stdout: '', stderr: '', mode: 'sandboxd', timedOut: false }))
    const ctx = context(run)
    await executeTool('shell.run', { command: 'date' }, ctx)
    await executeTool('python.run', { code: 'print(1)' }, ctx)
    expect(run.mock.calls[0]?.[0]).toMatchObject({ env: { TZ: 'Asia/Shanghai' } })
    expect(run.mock.calls[1]?.[0]).toMatchObject({ env: { TZ: 'Asia/Shanghai' } })
  })
})

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('file.read on a broken office file', () => {
  it('fails fast with the sentence to tell the user, without calling soffice', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-badfile-'))
    dirs.push(dir)
    const file = path.join(dir, '供应商合同-扫描件.docx')
    await writeFile(file, Buffer.from('random bytes, not a zip'))
    const ctx = context(vi.fn())
    ctx.paths = { resolveReal: async () => file } as unknown as ToolContext['paths']
    await expect(executeTool('file.read', { path: 'uploads/供应商合同-扫描件.docx' }, ctx)).rejects.toThrow(
      '这个文件打不开，可能是坏了或者加了密码，能重新导出一份吗？',
    )
  })
})
