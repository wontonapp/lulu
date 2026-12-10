import { describe, expect, it } from 'vitest'

import { executeTool, ToolError, type ToolContext } from '../src/tools.js'

function ctx(light: boolean): { ctx: ToolContext; resizes: unknown[] } {
  const resizes: unknown[] = []
  return {
    ctx: {
      taskId: 'task-1',
      userId: 'user-1',
      signal: new AbortController().signal,
      config: { searxngUrl: 'http://127.0.0.1:1' },
      exec: {
        resize: async (...args: unknown[]) => {
          resizes.push(args)
          return { ok: true }
        },
      },
      ...(light ? { light: true } : {}),
    } as unknown as ToolContext,
    resizes,
  }
}

describe('sandbox tools in the main chat', () => {
  it('refuses a sandbox call and points at task_dispatch', async () => {
    const { ctx: main, resizes } = ctx(true)
    await expect(executeTool('shell_run', { command: 'ls', __callId: 'c1' }, main)).rejects.toBeInstanceOf(ToolError)
    await expect(executeTool('env_request_resources', { cpu: 1, __callId: 'c2' }, main)).rejects.toMatchObject({
      category: 'invalid_input',
      message: expect.stringContaining('task_dispatch'),
    })
    expect(resizes).toEqual([])
  })

  it('runs the same call on a card', async () => {
    const { ctx: card, resizes } = ctx(false)
    await expect(executeTool('env_request_resources', { cpu: 1, __callId: 'c3' }, card)).resolves.toEqual({ ok: true })
    expect(resizes).toEqual([['task-1', 'user-1', 1, undefined, undefined]])
  })
})
