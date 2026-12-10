import { createServer as createHttpsServer } from 'node:https'
import { createServer as createHttpServer } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { saveInbound } from '../src/wechat/media.js'
import type { MessageItem } from '../src/wechat/types.js'

// The CDN is faked locally: resolution always lands on 127.0.0.1 and the
// certificate is the test one, so only the redirect rule is under test.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
vi.mock('../src/fetch-target.js', () => ({
  resolveFetchTarget: async (url: URL) => ({ url, addresses: [{ address: '127.0.0.1', family: 4 }] }),
  fetchErrorCategory: () => 'tool_failed',
}))

const HOST = 'https://novac2c.cdn.weixin.qq.com'
let server: ReturnType<typeof createHttpsServer>
let leap: ReturnType<typeof createHttpServer>
let port = 0
let leapPort = 0
let leapHits = 0
const dirs: string[] = []

beforeAll(async () => {
  leap = createHttpServer((_request, response) => {
    leapHits += 1
    response.writeHead(200, { 'content-type': 'image/jpeg' })
    response.end('redirected bytes')
  })
  await new Promise<void>((resolve) => leap.listen(0, '127.0.0.1', resolve))
  leapPort = (leap.address() as { port: number }).port
  server = createHttpsServer(
    { key: await readFile(path.join(import.meta.dirname, 'fixtures', 'mail-key.pem')), cert: await readFile(path.join(import.meta.dirname, 'fixtures', 'mail-cert.pem')) },
    (_request, response) => {
      response.writeHead(302, { location: `http://127.0.0.1:${leapPort}/c2c/real` })
      response.end()
    },
  )
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
  await new Promise<void>((resolve) => leap.close(() => resolve()))
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

beforeEach(() => { leapHits = 0 })

const item = (): MessageItem => ({ type: 2, image_item: { media: { full_url: `${HOST}:${port}/c2c/download` } } }) as MessageItem

describe('wechat media redirects', () => {
  it('refuses a CDN redirect onto loopback when the switch is off', async () => {
    const base = await mkdtemp(path.join(os.tmpdir(), 'wechat-redirect-'))
    dirs.push(base)
    await expect(saveInbound({ staging: base }, 'u1', item(), 'image')).rejects.toThrow(/回环/)
    expect(leapHits).toBe(0)
  })

  it('follows the same redirect when loopback is allowed', async () => {
    const base = await mkdtemp(path.join(os.tmpdir(), 'wechat-redirect-'))
    dirs.push(base)
    const saved = await saveInbound({ staging: base }, 'u1', item(), 'image', { allowLoopback: true })
    expect(saved.name).toMatch(/\.jpg$/)
    expect(leapHits).toBe(1)
  })
})
