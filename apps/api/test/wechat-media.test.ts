import { createServer } from 'node:http'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const dns = vi.hoisted(() => ({ answers: [] as { address: string; family: number }[] }))
vi.mock('node:dns/promises', () => ({ lookup: async () => dns.answers }))

import { mediaUrl, saveInbound, targetOf } from '../src/wechat/media.js'
import type { MessageItem } from '../src/wechat/types.js'

describe('wechat media addresses', () => {
  it('accepts the WeChat CDN over https', () => {
    expect(mediaUrl('https://novac2c.cdn.weixin.qq.com/c2c/download?encrypted_query_param=x').hostname).toBe('novac2c.cdn.weixin.qq.com')
    expect(mediaUrl('https://foo.cdn.weixin.qq.com/c2c/download').hostname).toBe('foo.cdn.weixin.qq.com')
  })


  it('refuses anything else', () => {
    for (const url of [
      'http://192.168.1.5/download',
      'http://169.254.169.254/latest/meta-data',
      'https://evil.test/cdn.weixin.qq.com',
      'https://cdn.weixin.qq.com.evil.test/download',
      'not a url',
    ]) {
      expect(() => mediaUrl(url)).toThrow()
    }
  })

  it('refuses plain http to the CDN', () => {
    expect(() => mediaUrl('http://novac2c.cdn.weixin.qq.com/c2c/download')).toThrow(/https/)
  })

  it('treats decimal and short loopback forms as loopback', () => {
    for (const url of ['http://2130706433:3031/x', 'http://127.1:3031/x']) {
      expect(() => mediaUrl(url)).toThrow(/回环/)
      expect(mediaUrl(url, true).hostname).toBe('127.0.0.1')
    }
  })

  it('only lets the loopback bridge through when the caller allows it', () => {
    for (const url of ['http://127.0.0.1:3999/download', 'http://localhost:3999/download', 'http://[::1]:3999/download']) {
      expect(() => mediaUrl(url)).toThrow()
      expect(mediaUrl(url, true).hostname).toBeDefined()
    }
    expect(mediaUrl('http://[::1]:3999/download', true).hostname).toBe('[::1]')
  })

  it('refuses protocols other than http(s)', () => {
    expect(() => mediaUrl('ftp://novac2c.cdn.weixin.qq.com/x')).toThrow(/http/)
    expect(() => mediaUrl('file:///etc/passwd')).toThrow()
  })

  it('accepts extra trusted suffixes from WECHAT_MEDIA_HOSTS', () => {
    expect(() => mediaUrl('https://img.qpic.cn/a.jpg')).toThrow()
    process.env.WECHAT_MEDIA_HOSTS = 'qpic.cn'
    try {
      expect(mediaUrl('https://img.qpic.cn/a.jpg').hostname).toBe('img.qpic.cn')
    } finally {
      delete process.env.WECHAT_MEDIA_HOSTS
    }
  })
})

describe('wechat media staging', () => {
  it('refuses a loopback URL unless the option is on', async () => {
    const server = createServer((_request, response) => response.end('jpeg'))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port
    const base = await mkdtemp(path.join(os.tmpdir(), 'wechat-media-'))
    try {
      const item = { type: 2, image_item: { media: { full_url: `http://127.0.0.1:${port}/download` } } } as MessageItem
      await expect(saveInbound({ staging: base }, 'u1', item, 'image')).rejects.toThrow(/回环/)
      await expect(saveInbound({ staging: base }, 'u1', item, 'image', { allowLoopback: true })).resolves.toMatchObject({ name: expect.stringMatching(/\.jpg$/) })
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(base, { recursive: true, force: true })
    }
  })

  it('strips brackets when dialling an IPv6 loopback', async () => {
    const target = await targetOf(new URL('http://[::1]:3000/x'), true)
    expect(target.addresses[0]).toEqual({ address: '::1', family: 6 })
  })

  it('refuses a CDN name that resolves into the link-local space', async () => {
    dns.answers = [{ address: '169.254.169.254', family: 4 }]
    const base = await mkdtemp(path.join(os.tmpdir(), 'wechat-media-'))
    try {
      const item = { type: 2, image_item: { media: { full_url: 'https://novac2c.cdn.weixin.qq.com/c2c/download' } } } as MessageItem
      await expect(saveInbound({ staging: base }, 'u1', item, 'image')).rejects.toThrow(/内网/)
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })

  it('writes the file and its directory owner-only', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'image/jpeg' })
      response.end('jpeg bytes')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port
    const base = await mkdtemp(path.join(os.tmpdir(), 'wechat-media-'))
    try {
      const item = { type: 2, image_item: { media: { full_url: `http://127.0.0.1:${port}/download` } } } as MessageItem
      const saved = await saveInbound({ staging: base }, 'u1', item, 'image', { allowLoopback: true })
      const file = path.join(base, saved.entry.slice('staging/'.length))
      expect((await stat(file)).mode & 0o777).toBe(0o600)
      expect((await stat(path.dirname(file))).mode & 0o777).toBe(0o700)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(base, { recursive: true, force: true })
    }
  })
})
