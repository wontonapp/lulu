import fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'

import type * as ToolsModule from '../src/tools.js'
import type { ToolContext } from '../src/tools.js'
import { buildTools } from '../src/agent.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100
const WORK_MS = 60

vi.mock('../src/tools.js', async (importOriginal) => {
  const actual = await importOriginal<typeof ToolsModule>()
  return {
    ...actual,
    executeTool: vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, WORK_MS))
      return { ok: true }
    }),
  }
})

type Executable = { execute(args: Record<string, unknown>, options: { toolCallId: string }): Promise<unknown> }

function tool(limit: number): Executable {
  const ctx = { taskId: 't', userId: 'u', signal: new AbortController().signal, config: { toolTimeoutMs: limit } } as unknown as ToolContext
  return (buildTools(ctx, async () => undefined, ctx.signal) as unknown as Record<string, Executable>)['shell_run']!
}

describe('the requested timeout is a floor', () => {
  it('a call asking for at least a second survives a short config', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 90 }), fc.integer({ min: 1_000, max: 3_000 }), async (configured, requested) => {
        const run = tool(configured)
        const outcome = await run.execute({ command: 'slow', timeoutMs: requested }, { toolCallId: 'c' }).then(
          () => 'ok',
          (error: { category?: string }) => error.category,
        )
        expect(outcome, `config ${configured}, asked ${requested}`).toBe('ok')
      }),
      { numRuns: Math.max(5, Math.floor(RUNS / 4)) },
    )
  })

  it('a call with no requested timeout uses the configured one', async () => {
    await expect(tool(5).execute({ command: 'slow' }, { toolCallId: 'c' })).rejects.toMatchObject({ category: 'tool_timeout' })
    await expect(tool(500).execute({ command: 'slow' }, { toolCallId: 'c' })).resolves.toEqual({ ok: true })
  })
})
