import { afterEach, describe, expect, it, vi } from 'vitest'

import { ExecClient, ExecUnavailable } from '../src/exec.js'

const config = { execUrl: 'http://sandboxd.test', execToken: 'key', execLocalFallback: false, execProbeMs: 50, shellMaxOutputBytes: 1_000 } as never
const paths = {} as never

function stub(execBody: string): void {
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const url = String(input)
    if (url.endsWith('/healthz')) return new Response('{}', { status: 200 })
    if (url.endsWith('/acquire')) {
      return new Response(JSON.stringify({ status: 'ready', sandbox: { tier: 'L1' } }), { status: 200 })
    }
    if (url.endsWith('/exec')) return new Response(execBody, { status: 200 })
    return new Response('{}')
  })
}

const run = (client: ExecClient) => client.run({ taskId: 't', userId: 'u', command: 'python3 x.py', timeoutMs: 5_000 })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('sandboxd exec stream', () => {
  it('reads chunks and the end exit code', async () => {
    stub('data: {"type":"start","tier":"L1"}\n\ndata: {"type":"chunk","stream":"stdout","chunk":"7\\n"}\n\ndata: {"type":"end","exitCode":0}\n\n')
    const result = await run(new ExecClient(config, paths))
    expect(result).toMatchObject({ exitCode: 0, stdout: '7\n', tier: 'L1', mode: 'sandboxd' })
  })

  it('surfaces an error frame with its category instead of a missing exit code', async () => {
    stub('data: {"type":"start","tier":"L0"}\n\nevent: error\ndata: {"code":"capacity","message":"user cpu quota"}\n\n')
    await expect(run(new ExecClient(config, paths))).rejects.toMatchObject({
      category: 'quota_exceeded',
      message: 'user cpu quota',
    })
    expect(ExecUnavailable).toBeDefined()
  })

  it('mounts a project based on who is running, not the task owner', async () => {
    const bodies: Record<string, unknown>[] = []
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/healthz')) return new Response('{}', { status: 200 })
      if (url.endsWith('/acquire')) {
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
        return new Response(JSON.stringify({ status: 'ready', sandbox: { tier: 'L1' } }), { status: 200 })
      }
      if (url.endsWith('/exec')) return new Response('data: {"type":"start"}\n\ndata: {"type":"end","exitCode":0}\n\n', { status: 200 })
      return new Response('{}')
    })
    const client = new ExecClient(config, paths, (_taskId, userId) => (userId === 'member' ? 'p1' : null))
    await client.run({ taskId: 't', userId: 'owner', projectUser: 'member', command: 'ls /project', timeoutMs: 5_000 })
    expect(bodies[0]).toMatchObject({ userId: 'owner', projectId: 'p1' })
    await client.run({ taskId: 't', userId: 'owner', projectUser: 'removed', command: 'ls /project', timeoutMs: 5_000 })
    expect(bodies[1]).not.toHaveProperty('projectId')
  })

  it('reports a pending queue as quota pressure', async () => {
    vi.stubGlobal('fetch', async (input: string | URL) => {
      if (String(input).endsWith('/healthz')) return new Response('{}', { status: 200 })
      return new Response(JSON.stringify({ status: 'queued', queue: { queuePosition: 2 } }), { status: 202 })
    })
    await expect(run(new ExecClient(config, paths))).rejects.toMatchObject({ category: 'quota_exceeded' })
  })
})
