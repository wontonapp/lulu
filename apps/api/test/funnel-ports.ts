import { createServer, type Server } from 'node:http'

const BLOCK_BASE = 20_000
const SENTINEL_BASE = 30_000
const BLOCKS = 100
const SIZE = 100

const held = new Map<number, Server>()

function opened(server: Server, port: number, host = '127.0.0.1'): Promise<boolean> {
  const { promise, resolve } = Promise.withResolvers<boolean>()
  server.once('error', () => resolve(false))
  server.listen(port, host, () => resolve(true))
  return promise
}

function closed(server: Server): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  server.close(() => resolve())
  return promise
}

async function portsFree(ports: number[]): Promise<boolean> {
  const checks = ports.map((port) => {
    const server = createServer()
    return { server, opened: opened(server, port, '0.0.0.0') }
  })
  const free = (await Promise.all(checks.map((check) => check.opened))).every(Boolean)
  await Promise.all(checks.map((check) => closed(check.server)))
  return free
}

/**
 * Claim a host port block by listening on its sentinel port. The kernel owns
 * the claim: when this process dies the listener closes, with no stale files,
 * reclaim pass or TOCTOU. nginx later uses the block itself, not the sentinel.
 */
export async function reservePorts(count: number): Promise<number[]> {
  const start = Math.floor(Math.random() * BLOCKS)
  for (let step = 0; step < BLOCKS; step += 1) {
    const index = (start + step) % BLOCKS
    const sentinel = SENTINEL_BASE + index
    const server = createServer()
    if (!(await opened(server, sentinel))) continue
    const base = BLOCK_BASE + index * SIZE
    const ports = Array.from({ length: count }, (_, offset) => base + offset)
    if (await portsFree(ports)) {
      held.set(sentinel, server)
      return ports
    }
    await closed(server)
  }
  throw new Error('no free funnel port block')
}

export async function releasePorts(ports: number[]): Promise<void> {
  const index = (ports[0]! - BLOCK_BASE) / SIZE
  const server = held.get(SENTINEL_BASE + index)
  if (!server) return
  held.delete(SENTINEL_BASE + index)
  await closed(server)
}

export async function closePortLocks(): Promise<void> {
  const servers = [...held.values()]
  held.clear()
  await Promise.all(servers.map(closed))
}
