import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { buildTools } from '../src/agent.js'
import { executeTool, type ToolContext } from '../src/tools.js'

const dirs: string[] = []
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }) })

async function context(): Promise<ToolContext> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-help-'))
  dirs.push(dir)
  return {
    taskId: 't', userId: 'u', actingUserId: 'u', timezone: 'Asia/Shanghai',
    config: { toolTimeoutMs: 5_000, fetchAllowedNets: [] } as never,
    paths: { resolveReal: async () => path.join(dir, 'x') } as never,
    exec: {} as never, preview: {} as never, signal: new AbortController().signal,
    publish: async () => undefined,
    plan: { replace: async () => [], update: async () => ({}) } as never,
    ask: async () => undefined, remember: async () => undefined, finish: async () => undefined,
    recordDeliverable: () => undefined,
  } as never
}

describe('help tools', () => {
  it('registers a native read_help and returns real in-site links', async () => {
    const ctx = await context()
    const tools = buildTools(ctx, async () => undefined, ctx.signal)
    expect(Object.keys(tools)).toContain('read_help')
    const index = await executeTool('read_help', { path: 'index.md' }, ctx) as { content: string }
    expect(index.content).toContain('/help')
    expect(index.content).toMatch(/\]\(\//)
  })
})
