import type { HealthProbe } from './types.js'

const HEALTH_TTL_MS = 10_000

export interface BackendHealth {
  online: boolean
  /** Why the last probe failed; absent while online. */
  reason?: string
  /** Last successful probe, across this process's lifetime. */
  lastOnlineAt: number | null
}

/**
 * Configured backends plus a short health cache. A backend that is down stays
 * visible (the queue page says offline, with the reason and last contact) but
 * is never chosen for work.
 */
export class HealthPool<C, B extends { readonly id: string; probe(): Promise<HealthProbe> }> {
  readonly #backends: B[]
  readonly #health = new Map<string, { ok: boolean; at: number; reason?: string }>()
  readonly #lastOnline = new Map<string, number>()

  constructor(configs: C[], factory: (config: C) => B) {
    this.#backends = configs.map(factory)
  }

  list(): B[] {
    return this.#backends
  }

  get(id: string): B | undefined {
    return this.#backends.find((backend) => backend.id === id)
  }

  cachedHealth(id: string): boolean {
    const row = this.#health.get(id)
    return row?.ok === true && Date.now() - row.at < HEALTH_TTL_MS
  }

  status(id: string): BackendHealth {
    const row = this.#health.get(id)
    return {
      online: this.cachedHealth(id),
      ...(row && !row.ok ? { reason: row.reason ?? '连不上' } : {}),
      lastOnlineAt: this.#lastOnline.get(id) ?? null,
    }
  }

  /** Probes every backend whose cache expired, or all of them when forced. */
  async probe(force = false): Promise<void> {
    await Promise.all(
      this.#backends.map(async (backend) => {
        const row = this.#health.get(backend.id)
        if (!force && row && Date.now() - row.at < HEALTH_TTL_MS) return
        let result: HealthProbe
        try {
          result = await backend.probe()
        } catch (error) {
          result = { ok: false, reason: error instanceof Error ? error.message : String(error) }
        }
        const at = Date.now()
        if (result.ok) this.#lastOnline.set(backend.id, at)
        this.#health.set(backend.id, { ok: result.ok, at, ...(result.ok ? {} : { reason: result.reason ?? '连不上' }) })
      }),
    )
  }

  /** Drops the cache so the next dispatch re-probes (after a transport error). */
  invalidate(id: string): void {
    this.#health.delete(id)
  }
}
