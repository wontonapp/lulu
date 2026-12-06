import { describe, expect, it } from 'vitest'

import { buildTools } from '../src/agent.js'
import { executeTool, type ToolContext } from '../src/tools.js'

function context(created: unknown[]): ToolContext {
  return {
    taskId: 't', userId: 'u', actingUserId: 'u', timezone: 'Asia/Shanghai',
    config: { toolTimeoutMs: 5_000 }, paths: {} as never, exec: {} as never, preview: {} as never,
    signal: new AbortController().signal, publish: async () => undefined,
    plan: { replace: async () => [], update: async () => ({}) } as never,
    ask: async () => undefined, remember: async () => undefined, finish: async () => undefined,
    recordDeliverable: () => undefined,
    scheduleCreate: async (input: { title: string; prompt: string; cron: string }) => {
      created.push(input)
      return { schedule: { id: 's1', ...input, nextRunAt: '2026-12-06T23:00:00.000Z' } }
    },
  } as never
}

describe('schedule tools', () => {
  it('creates a reminder and reports the next run', async () => {
    const created: unknown[] = []
    const ctx = context(created)
    const tools = buildTools(ctx, async () => undefined, ctx.signal)
    expect(Object.keys(tools)).toContain('schedule.create')
    const result = await executeTool('schedule.create', { title: '早餐提醒', prompt: '准备早餐', cron: '0 7 * * *' }, ctx) as { schedule: { id: string; nextRunAt: string } }
    expect(created).toEqual([{ title: '早餐提醒', prompt: '准备早餐', cron: '0 7 * * *' }])
    expect(result.schedule.nextRunAt).toBe('2026-12-06T23:00:00.000Z')
  })

  it('throws when creation fails so the model cannot claim success', async () => {
    const ctx = context([])
    ctx.scheduleCreate = async () => { throw new Error('cron 不对') }
    await expect(executeTool('schedule.create', { title: 'x', prompt: 'y', cron: 'bad' }, ctx)).rejects.toThrow('cron 不对')
  })
})
