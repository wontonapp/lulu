import fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'

import type * as ToolsModule from '../src/tools.js'
import type { ToolContext } from '../src/tools.js'
import { buildTools } from '../src/agent.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100

let mode: 'ok' | 'fail' = 'ok'

vi.mock('../src/tools.js', async (importOriginal) => {
  const actual = await importOriginal<typeof ToolsModule>()
  return {
    ...actual,
    executeTool: vi.fn(async () => {
      if (mode === 'fail') throw new Error('boom')
      return { ok: true }
    }),
  }
})

type Executable = { execute(args: Record<string, unknown>, options: { toolCallId: string }): Promise<unknown> }

function toolbox(): Record<string, Executable> {
  const ctx = { taskId: 't', userId: 'u', signal: new AbortController().signal, config: { toolTimeoutMs: 5_000 } } as unknown as ToolContext
  return buildTools(ctx, async () => undefined, ctx.signal) as unknown as Record<string, Executable>
}

const tool = () => toolbox()['shell_run']!

describe('three consecutive failures stop the same tool', () => {
  it('the third failed streak carries a stop hint, a success resets it', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 9 }), async (steps) => {
        const run = tool()
        let streak = 0
        for (const [index, success] of steps.entries()) {
          mode = success ? 'ok' : 'fail'
          const outcome = await run.execute({ command: 'x' }, { toolCallId: `c${index}` }).then(
            () => null,
            (error: Error) => error.message,
          )
          if (success) {
            expect(outcome).toBeNull()
            streak = 0
            continue
          }
          streak += 1
          if (streak >= 3) expect(outcome).toContain(`连续 ${streak} 次失败`)
          else expect(outcome).toBe('boom')
        }
      }),
      { numRuns: Math.max(5, Math.floor(RUNS / 10)) },
    )
  })

  it('counts per tool, not across tools', async () => {
    const tools = toolbox()
    mode = 'fail'
    const shell = (id: string) => tools['shell_run']!.execute({ command: 'x' }, { toolCallId: id })
    const python = (id: string) => tools['python_run']!.execute({ code: 'x' }, { toolCallId: id })
    await expect(shell('a')).rejects.toThrow('boom')
    await expect(python('p1')).rejects.toThrow('boom')
    await expect(shell('b')).rejects.toThrow('boom')
    await expect(python('p2')).rejects.toThrow('boom')
    await expect(shell('c')).rejects.toThrow('连续 3 次失败')
    await expect(python('p3')).rejects.toThrow('连续 3 次失败')
  })
})
