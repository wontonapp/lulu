import type { ImageBackendConfig } from '../config.js'
import type { Db } from '../db.js'
import type { ImageBackend, ImageResult } from '../gen/image.js'
import type { HealthPool } from '../gen/pool.js'
import { GpuBusyError, TransportError } from '../gen/types.js'
import { ImageGenError, type ImageGenFile, type ImageGenHandle, type ImageGenProvider, type ImageGenRequest, type ImageGenStatus } from './provider.js'

const PROBE_MS = 3_000
const IDLE_MS = 1_000
const MAX_ATTEMPTS = 3

class CallTimeout extends Error {
  constructor(ms: number) {
    super(`生图机器 ${Math.round(ms / 1_000)} 秒没画完`)
  }
}

interface Job {
  id: string
  request: ImageGenRequest
  createdAt: number
  deadline: number
  state: ImageGenStatus['state']
  done: number
  results: ImageGenFile[]
  error?: ImageGenStatus['error']
}


function sleep(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, ms)
  return promise
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  const timeout = Promise.withResolvers<never>()
  const timer = setTimeout(() => timeout.reject(new CallTimeout(ms)), ms)
  return Promise.race([work, timeout.promise]).finally(() => clearTimeout(timer))
}

function rejected(error: unknown): 'content' | 'upstream' | 'timeout' {
  if (error instanceof CallTimeout) return 'timeout'
  const message = error instanceof Error ? error.message : String(error)
  return /content|safety|moderation|policy|invalid image|审核|违规|拒/i.test(message) ? 'content' : 'upstream'
}

/**
 * One FIFO for chat images on the configured OpenAI Images pool. Only one job
 * runs at a time and nothing starts while a mint job holds the card, so the
 * potion queue keeps priority. State lives in memory: a restart marks the
 * bubbles through the service instead of resuming HTTP calls.
 */
export class LocalImageGenProvider implements ImageGenProvider {
  readonly #pool: HealthPool<ImageBackendConfig, ImageBackend>
  readonly #db: Db
  readonly #queue: Job[] = []
  readonly #jobs = new Map<string, Job>()
  readonly #queueTimeoutMs: number
  readonly #offlineTimeoutMs: number
  readonly #callTimeoutMs: number
  #active: Job | null = null
  #timer: NodeJS.Timeout | undefined
  #stopped = false
  #probedAt = 0
  #seq = 0

  constructor(input: { pool: HealthPool<ImageBackendConfig, ImageBackend>; db: Db; queueTimeoutMs?: number; offlineTimeoutMs?: number; callTimeoutMs?: number }) {
    this.#pool = input.pool
    this.#db = input.db
    this.#queueTimeoutMs = input.queueTimeoutMs ?? 180_000
    this.#offlineTimeoutMs = input.offlineTimeoutMs ?? 20_000
    this.#callTimeoutMs = input.callTimeoutMs ?? 200_000
  }

  async #probe(): Promise<void> {
    if (Date.now() - this.#probedAt < PROBE_MS) return
    this.#probedAt = Date.now()
    await this.#pool.probe()
  }

  async submit(request: ImageGenRequest): Promise<ImageGenHandle> {
    await this.#probe()
    const healthy = this.#healthy()
    if (healthy.length === 0) throw new ImageGenError('upstream_unavailable', '生图机器现在都连不上，等它上线再画')
    if (request.references.length > 0 && !healthy.some((backend) => backend.capabilities.supportsEdit)) {
      throw new ImageGenError('upstream_error', '现在的生图机器不收参考图')
    }
    const caps = healthy.reduce(
      (best, backend) => ({
        maxWidth: Math.max(best.maxWidth, backend.capabilities.maxWidth),
        maxHeight: Math.max(best.maxHeight, backend.capabilities.maxHeight),
      }),
      { maxWidth: 0, maxHeight: 0 },
    )
    if (request.width > caps.maxWidth || request.height > caps.maxHeight) {
      throw new ImageGenError('invalid_input', `生图机器最大 ${caps.maxWidth}×${caps.maxHeight}`)
    }
    const id = `img-${Date.now().toString(36)}-${(this.#seq += 1)}`
    const now = Date.now()
    const job: Job = { id, request, createdAt: now, deadline: now + this.#queueTimeoutMs, state: 'queued', done: 0, results: [] }
    this.#jobs.set(id, job)
    this.#queue.push(job)
    this.#wake()
    return { id, position: this.#queue.indexOf(job) + 1 + (this.#active === null ? 0 : 1) }
  }

  status(id: string): ImageGenStatus | undefined {
    const job = this.#jobs.get(id)
    if (!job) return undefined
    const queued = job.state === 'queued' ? this.#queue.indexOf(job) : -1
    return {
      state: job.state,
      position: job.state === 'running' ? 1 : queued >= 0 ? queued + 1 + (this.#active === null ? 0 : 1) : null,
      done: job.done,
      results: job.results,
      ...(job.error ? { error: job.error } : {}),
    }
  }

  forget(id: string): void {
    this.#jobs.delete(id)
    const at = this.#queue.findIndex((job) => job.id === id)
    if (at >= 0) this.#queue.splice(at, 1)
  }

  stop(): void {
    this.#stopped = true
    clearTimeout(this.#timer)
    this.#timer = undefined
  }

  #healthy(): ImageBackend[] {
    return this.#pool.list().filter((backend) => this.#pool.cachedHealth(backend.id))
  }

  #wake(): void {
    if (this.#stopped || this.#timer !== undefined) return
    this.#timer = setTimeout(() => {
      this.#timer = undefined
      void this.#tick()
    }, 0)
  }

  #later(ms: number): void {
    if (this.#stopped || this.#timer !== undefined) return
    this.#timer = setTimeout(() => {
      this.#timer = undefined
      void this.#tick()
    }, ms)
  }

  #mintBusy(): boolean {
    return this.#db.raw.prepare("SELECT 1 AS n FROM gen_jobs WHERE state IN ('dispatched', 'running') LIMIT 1").get() !== undefined
  }

  #fail(job: Job, category: NonNullable<ImageGenStatus['error']>['category'], message: string): void {
    if (job.state === 'failed' || job.state === 'done') return
    job.state = 'failed'
    job.error = { category, message }
  }

  async #tick(): Promise<void> {
    if (this.#stopped || this.#active !== null) return
    const job = this.#queue[0]
    if (!job) return
    await this.#probe()
    if (this.#healthy().length === 0) {
      if (Date.now() - job.createdAt > this.#offlineTimeoutMs) {
        this.#fail(job, 'upstream_unavailable', `生图机器离线了，等了 ${Math.round(this.#offlineTimeoutMs / 1_000)} 秒也没上线`)
        this.#queue.shift()
      }
      this.#later(IDLE_MS)
      return
    }
    if (this.#mintBusy()) {
      if (Date.now() > job.deadline) {
        this.#fail(job, 'upstream_timeout', '药水的活一直占着生图机器，排太久了')
        this.#queue.shift()
      }
      this.#later(IDLE_MS)
      return
    }
    this.#queue.shift()
    this.#active = job
    job.state = 'running'
    void this.#run(job)
  }

  #pick(job: Job): ImageBackend | undefined {
    return this.#healthy().find((backend) => {
      if (job.request.references.length > 0 && !backend.capabilities.supportsEdit) return false
      return job.request.width <= backend.capabilities.maxWidth && job.request.height <= backend.capabilities.maxHeight
    })
  }

  /** Waits out a busy card inside the job's overall queue deadline. */
  async #room(job: Job): Promise<boolean> {
    while (!this.#stopped) {
      if (Date.now() > job.deadline) {
        this.#fail(job, 'upstream_timeout', '生图机器一直忙，排太久了')
        return false
      }
      if (!this.#mintBusy() && this.#healthy().length > 0) return true
      await sleep(IDLE_MS)
      await this.#probe()
    }
    return false
  }

  async #one(job: Job, backend: ImageBackend, index: number): Promise<ImageResult | null> {
    const input = job.request
    const options = { width: input.width, height: input.height }
    try {
      const result = input.references.length > 0
        ? await withTimeout(backend.edit(input.references, input.prompt, options), this.#callTimeoutMs)
        : await withTimeout(backend.generate(input.prompt, options), this.#callTimeoutMs)
      job.results.push({ name: `${index + 1}.png`, mime: result.mime, bytes: result.bytes })
      job.done += 1
      return result
    } catch (error) {
      if (error instanceof GpuBusyError) {
        await sleep(Math.min(Math.max(error.retryAfterMs, 500), IDLE_MS))
        return null
      }
      throw error
    }
  }

  async #run(job: Job): Promise<void> {
    try {
      for (let index = 0; index < job.request.count; index += 1) {
        let settled = false
        for (let attempt = 0; attempt < MAX_ATTEMPTS && !settled; ) {
          if (Date.now() > job.deadline) {
            this.#fail(job, 'upstream_timeout', '生图机器一直忙，排太久了')
            return
          }
          if (!(await this.#room(job))) return
          const backend = this.#pick(job)
          if (!backend) {
            await sleep(IDLE_MS)
            continue
          }
          try {
            if (await this.#one(job, backend, index)) settled = true
          } catch (error) {
            const kind = rejected(error)
            if (kind === 'content') {
              this.#fail(job, 'upstream_error', '这张内容被上游拒了，换个说法或换张参考图再试')
              return
            }
            if (kind === 'timeout') {
              this.#fail(job, 'upstream_timeout', error instanceof Error ? error.message : String(error))
              return
            }
            attempt += 1
            if (error instanceof TransportError) {
              this.#pool.invalidate(backend.id)
              await sleep(IDLE_MS)
            } else {
              this.#fail(job, 'upstream_error', error instanceof Error ? error.message : String(error))
              return
            }
          }
        }
        if (!settled) {
          this.#fail(job, 'upstream_unavailable', '换了几台机器都没画出来，图床可能连不上')
          return
        }
      }
      job.state = 'done'
    } finally {
      this.#active = null
      this.#wake()
    }
  }
}
