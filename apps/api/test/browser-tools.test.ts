import { describe, expect, it } from 'vitest'

import { TOOLS } from '@cellar/shared'

import { buildTools } from '../src/agent.js'
import { executeTool, hasToolExecutor, ToolError, type ToolContext } from '../src/tools.js'

function harness(): { ctx: ToolContext; calls: { action: string; args: Record<string, unknown> }[] } {
  const calls: { action: string; args: Record<string, unknown> }[] = []
  const ctx = {
    taskId: 'task-1',
    userId: 'user-1',
    signal: new AbortController().signal,
    exec: {
      browserAction: async (_taskId: string, _userId: string, action: string, args: Record<string, unknown>) => {
        calls.push({ action, args })
        return { ok: true }
      },
    },
    config: {
      previewAgentOrigin: 'http://172.30.0.1:3027',
      appOrigins: ['http://127.0.0.1:3020'],
    },
  } as unknown as ToolContext
  return { ctx, calls }
}

describe('browser DOM tools', () => {
  it('has an executor for every catalogued tool', () => {
    expect(TOOLS.filter((tool) => !hasToolExecutor(tool.name)).map((tool) => tool.name)).toEqual([])
  })

  it('forwards query selector and limit', async () => {
    const { ctx, calls } = harness()
    await executeTool('browser_query', { selector: 'nav a', limit: 5, __callId: 'c1' }, ctx)
    expect(calls).toEqual([{ action: 'query', args: { selector: 'nav a', limit: 5 } }])
  })

  it('reads one region with browser_text when a selector is given', async () => {
    const { ctx, calls } = harness()
    await executeTool('browser_text', { selector: 'main', __callId: 'c2' }, ctx)
    expect(calls).toEqual([{ action: 'text', args: { selector: 'main' } }])
  })

  it('requires selector for query and both dimensions for viewport', async () => {
    const { ctx } = harness()
    await expect(executeTool('browser_query', { __callId: 'c3' }, ctx)).rejects.toBeInstanceOf(ToolError)
    await expect(executeTool('browser_viewport', { width: 390, __callId: 'c4' }, ctx)).rejects.toMatchObject({
      category: 'invalid_input',
    })
  })

  it('does not double the extension on screenshot names', async () => {
    const { ctx } = harness()
    const ctx2 = ctx as unknown as { paths: { writeBuffer: (u: string, t: string, p: string) => Promise<void> } }
    const written: string[] = []
    ctx2.paths = { writeBuffer: async (_u, _t, target) => void written.push(target) }
    ;(ctx as unknown as { publish: () => Promise<void> }).publish = async () => undefined
    ;(ctx as unknown as { exec: { browserAction: unknown } }).exec.browserAction = async () => ({ png: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', url: 'http://x' })
    await executeTool('browser_screenshot', { name: 'home.png', __callId: 'c6' }, ctx)
    expect(written[0]).toBe('public/screens/home.jpg')
  })

  it('opens task-local files through file URLs', async () => {
    const { ctx, calls } = harness()
    await executeTool('browser_open', { url: '/task/public/index.html', __callId: 'c7' }, ctx)
    await executeTool('browser_open', { url: 'file:///task/public/x.html', __callId: 'c8' }, ctx)
    await executeTool('browser_open', { url: 'public/index.html', __callId: 'c9' }, ctx)
    await executeTool('browser_open', { url: './.work/shot.png', __callId: 'c10' }, ctx)
    expect(calls.map((call) => call.args.url)).toEqual([
      'file:///task/public/index.html',
      'file:///task/public/x.html',
      'file:///task/public/index.html',
      'file:///task/.work/shot.png',
    ])
  })

  it('routes preview paths through the sandbox gateway', async () => {
    const { ctx, calls } = harness()
    await executeTool('browser_open', { url: '/p/abc/grant/index.html', __callId: 'c11' }, ctx)
    await executeTool('browser_open', { url: 'http://127.0.0.1:3020/p/abc/grant/index.html', __callId: 'c12' }, ctx)
    expect(calls.map((call) => call.args.url)).toEqual([
      'http://172.30.0.1:3027/p/abc/grant/index.html',
      'http://172.30.0.1:3027/p/abc/grant/index.html',
    ])
  })

  it('asks for a preview instead of a site path', async () => {
    const { ctx } = harness()
    for (const url of ['/scheduled', '/pages/abc', '/api/auth/login', 'http://172.30.0.1:3020/api/auth/me', 'http://127.0.0.1:3020/scheduled', 'http://172.30.0.1:3027/pages/abc']) {
      await expect(executeTool('browser_open', { url, __callId: 'c16' }, ctx)).rejects.toMatchObject({ category: 'invalid_input' })
    }
  })

  it('refuses to run auth curls', async () => {
    const { ctx } = harness()
    await expect(
      executeTool('shell_run', { command: 'curl -s http://172.30.0.1:3020/api/auth/me', __callId: 'c17' }, ctx),
    ).rejects.toMatchObject({ category: 'invalid_input' })
  })

  it('rejects bare text and files outside the task', async () => {
    const { ctx } = harness()
    await expect(executeTool('browser_open', { url: 'hello', __callId: 'c14' }, ctx)).rejects.toMatchObject({ category: 'invalid_input' })
    await expect(executeTool('browser_open', { url: 'file:///etc/hosts', __callId: 'c15' }, ctx)).rejects.toMatchObject({ category: 'invalid_input' })
  })

describe('consecutive tool failures', () => {
  it('stops a browser tool after three failures in a row', async () => {
    const { ctx } = harness()
    ;(ctx as unknown as { config: Record<string, unknown> }).config.toolTimeoutMs = 5_000
    ;(ctx as unknown as { exec: { browserAction: unknown } }).exec.browserAction = async () => {
      throw new Error('net::ERR_ACCESS_DENIED')
    }
    const tools = buildTools(ctx, async () => undefined, ctx.signal)
    const open = tools['browser_open'] as unknown as { execute: (args: Record<string, unknown>, options: { toolCallId: string }) => Promise<unknown> }
    await expect(open.execute({ url: '/task/public/index.html' }, { toolCallId: 'a' })).rejects.toThrow('ERR_ACCESS_DENIED')
    await expect(open.execute({ url: '/task/public/index.html' }, { toolCallId: 'b' })).rejects.toThrow('ERR_ACCESS_DENIED')
    await expect(open.execute({ url: '/task/public/index.html' }, { toolCallId: 'c' })).rejects.toThrow('browser_open 连续 3 次失败')
    ;(ctx as unknown as { exec: { browserAction: unknown } }).exec.browserAction = async () => ({ ok: true })
    await expect(open.execute({ url: '/task/public/index.html' }, { toolCallId: 'd' })).resolves.toEqual({ ok: true })
  })
})

  it('forwards viewport size', async () => {

    const { ctx, calls } = harness()
    await executeTool('browser_viewport', { width: 390, height: 844, __callId: 'c5' }, ctx)
    expect(calls).toEqual([{ action: 'viewport', args: { width: 390, height: 844 } }])
  })
})
