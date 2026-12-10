import { createServer } from 'node:http'

import { describe, expect, it } from 'vitest'

import { reservePorts, releasePorts } from './funnel-ports.js'

function sentinelOf(ports: number[]): number {
  return 30_000 + (ports[0]! - 20_000) / 100
}

function canListen(port: number): Promise<boolean> {
  const server = createServer()
  const { promise, resolve } = Promise.withResolvers<boolean>()
  server.once('error', () => resolve(false))
  server.listen(port, '127.0.0.1', () => {
    server.close(() => resolve(true))
  })
  return promise
}

describe('funnel port claims', () => {
  it('gives concurrent callers different blocks', async () => {
    const claimed = await Promise.all(Array.from({ length: 8 }, () => reservePorts(1)))
    try {
      expect(new Set(claimed.map((ports) => ports[0])).size).toBe(claimed.length)
    } finally {
      await Promise.all(claimed.map((ports) => releasePorts(ports)))
    }
  })

  it('holds the sentinel until the block is released', async () => {
    const ports = await reservePorts(1)
    try {
      expect(await canListen(sentinelOf(ports))).toBe(false)
    } finally {
      await releasePorts(ports)
    }
    expect(await canListen(sentinelOf(ports))).toBe(true)
  })
})
