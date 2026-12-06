import { createServer, type Server } from 'node:http'

import { afterEach, describe, expect, it } from 'vitest'

import { executeTool, ToolError, type ToolContext } from '../src/tools.js'
import { parseCidr } from '../src/webhook.js'

const servers: Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))))
})

function context(allow: string[] = []): ToolContext {
  return {
    taskId: 't1',
    userId: 'u1',
    timezone: 'Asia/Shanghai',
    config: {
      fetchTimeoutMs: 5_000,
      fetchMaxBytes: 1024 * 1024,
      webhookAllowedNets: allow.map((item) => parseCidr(item)).filter((item) => item !== null),
      fetchAllowedNets: allow.map((item) => parseCidr(item)).filter((item) => item !== null),
    } as ToolContext['config'],
    paths: {} as ToolContext['paths'],
    exec: {} as ToolContext['exec'],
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

async function serve(): Promise<{ base: string; server: Server }> {
  const server = createServer((req, res) => {
    if (req.url === '/redirect-private') {
      res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data' })
      res.end()
      return
    }
    if (req.url === '/loop') {
      res.writeHead(302, { location: '/loop' })
      res.end()
      return
    }
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('HELLO')
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { base: `http://127.0.0.1:${(server.address() as { port: number }).port}`, server }
}

describe('web.fetch address guard', () => {
  it('rejects loopback, private and metadata literals', async () => {
    for (const url of ['http://127.0.0.1:1/', 'http://192.168.56.1:1/', 'http://169.254.169.254/latest/meta-data']) {
      await expect(executeTool('web.fetch', { url }, context())).rejects.toMatchObject({ category: 'blocked_address' })
    }
  })

  it('re-checks every redirect hop', async () => {
    const { base } = await serve()
    await expect(executeTool('web.fetch', { url: `${base}/redirect-private` }, context(['127.0.0.0/8']))).rejects.toMatchObject({
      category: 'blocked_address',
    })
  })

  // 127/8 is hard-denied even with an allowlist, so these servers are only
  // reachable as a target; the resolver tests cover redirect handling.
  it('caps the redirect chain', async () => {
    const { base } = await serve()
    const error = await executeTool('web.fetch', { url: `${base}/loop` }, context(['127.0.0.0/8'])).catch((failure: unknown) => failure)
    expect(error).toMatchObject({ category: 'blocked_address' })
  })

  it('blocks loopback even when the allowlist names it', async () => {
    const { base } = await serve()
    const error = await executeTool('web.fetch', { url: base }, context(['127.0.0.0/8'])).catch((failure: unknown) => failure)
    expect(error).toMatchObject({ category: 'blocked_address' })
  })
})
