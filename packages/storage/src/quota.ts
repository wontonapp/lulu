import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { StorageError } from './layout.js'
import type { Usage } from './types.js'

const run = promisify(execFile)
const CACHE_MS = 30_000

interface Cached {
  bytes: number
  scannedAt: number
}

async function measure(target: string): Promise<number> {
  const { stdout } = await run('du', ['-sb', target], { maxBuffer: 4 * 1024 * 1024 }).catch(() => ({ stdout: '0\t' }))
  return Number.parseInt(stdout.split('\t')[0] ?? '0', 10) || 0
}

/**
 * Whole-user usage, cached briefly. Writes reserve their size up front so two
 * concurrent uploads cannot both pass the check.
 */
export class Quota {
  readonly #limit: (userId: string) => Promise<number>
  readonly #scan: (userId: string) => string[]
  readonly #cache = new Map<string, Cached>()
  readonly #pending = new Map<string, number>()

  constructor(options: { limit: (userId: string) => Promise<number>; scan: (userId: string) => string[] }) {
    this.#limit = options.limit
    this.#scan = options.scan
  }

  async bytes(userId: string): Promise<number> {
    const pending = this.#pending.get(userId) ?? 0
    const cached = this.#cache.get(userId)
    if (cached && Date.now() - cached.scannedAt < CACHE_MS) return cached.bytes + pending
    let total = 0
    for (const dir of this.#scan(userId)) total += await measure(dir)
    this.#cache.set(userId, { bytes: total, scannedAt: Date.now() })
    return total + pending
  }

  async usage(userId: string): Promise<Usage> {
    return {
      userId,
      bytes: await this.bytes(userId),
      quotaBytes: await this.#limit(userId),
      scannedAt: new Date().toISOString(),
    }
  }

  invalidate(userId: string): void {
    this.#cache.delete(userId)
  }

  async reserve(userId: string, extra: number): Promise<void> {
    const used = await this.bytes(userId)
    const limit = await this.#limit(userId)
    if (used + extra > limit) {
      throw new StorageError('quota_exceeded', `storage quota exceeded (${used + extra} > ${limit} bytes)`, 429)
    }
    this.#pending.set(userId, (this.#pending.get(userId) ?? 0) + extra)
  }

  /** Drops the reservation and forces the next read to rescan the real tree. */
  settle(userId: string, reserved: number): void {
    this.#pending.set(userId, Math.max(0, (this.#pending.get(userId) ?? 0) - reserved))
    if ((this.#pending.get(userId) ?? 0) === 0) this.#pending.delete(userId)
    this.#cache.delete(userId)
  }
}
