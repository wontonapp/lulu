import { describe, expect, it, vi } from 'vitest'

import type { ToolContext } from '../src/tools.js'
import { buildTools } from '../src/agent.js'

vi.mock('../src/tools.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tools.js')>()
  return {
    ...actual,
    executeTool: vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200))
      return { ok: true }
    }),
  }
})

function harness(): ToolContext {
  return {
    taskId: 'task-1',
    userId: 'user-1',
    signal: new AbortController().signal,
    config: { toolTimeoutMs: 50 },
  } as unknown as ToolContext
}

type Executable = { execute(args: Record<string, unknown>, options: { toolCallId: string }): Promise<unknown> }

describe('tool timeout', () => {
  it('uses the timeout the tool call asked for when it is longer', async () => {
    const ctx = harness()
    const tools = buildTools(ctx, async () => undefined, ctx.signal) as unknown as Record<string, Executable>
    await expect(tools['shell.run']!.execute({ command: 'slow', timeoutMs: 500 }, { toolCallId: 'c1' })).resolves.toEqual({ ok: true })
  })

  it('still cuts a call that asked for nothing at the configured limit', async () => {
    const ctx = harness()
    const tools = buildTools(ctx, async () => undefined, ctx.signal) as unknown as Record<string, Executable>
    await expect(tools['shell.run']!.execute({ command: 'slow' }, { toolCallId: 'c2' })).rejects.toMatchObject({ category: 'tool_timeout' })
  })
})
