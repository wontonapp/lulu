import { randomInt, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DueTimer } from '../due-timer.js'
import type { Db } from '../db.js'
import type { GenBackendConfig, ImageBackendConfig } from '../config.js'
import type { CheckResult } from '../mint/pipeline.js'
import { MAX_ACTION_SEC, MIN_ACTION_SEC } from '../mint/constants.js'
import type { ImageBackend, ImageResult } from './image.js'
import { checkFrames, type FrameVerdict } from './frame-check.js'
import { makeLoop, makeOnce } from './loop.js'
import type { GenFile, MintMedia } from './media.js'
import { finalPrompt, type MotionTail } from './prompt.js'
import type { HealthPool } from './pool.js'
import type { PollResult, VideoBackend } from './types.js'
import { BackendError, GpuBusyError, JOB_TIMEOUT_BASE_MS, JOB_TIMEOUT_PER_SEC_MS, MAX_JOB_ATTEMPTS, TransportError } from './types.js'

const TICK_MS = 2_000
/** A queued job with every backend of its kind offline this long is not coming back soon. */
const OFFLINE_FAIL_MS = 120_000
/** All quality re-draws in one version (gate + audit + image) share this budget. */
export const MAX_QUALITY_REDRAWS = 4
export interface PlanAction {
  name: string
  motion: string
  /** Closing sentence by clip type; unused on image jobs. */
  tail: MotionTail
  durationSec: number
  petId: string
  kind?: 'video' | 'image'
  /** Reference image file for an image job. */
  refFile?: string
  /** Close-up of the reference face, sent as a second image. */
  refExtraFile?: string
  /** The owner's own photo, sent after the face as a third reference. */
  refPhoto?: string
  /** Plan index whose produced file is this job's reference. */
  refFrom?: number
  /** Image audit before dependants run. */
  audit?: boolean
  /** Which image audit the finalizer runs. */
  auditKind?: 'portrait' | 'turnaround'
  /** The character design includes a tail; portrait audits may allow one. */
  hasTail?: boolean
  /** The design brief names a nose (pig and the like); the portrait audit may allow a snout. */
  hasNose?: boolean
  /** User-designed character: keep its body, limbs, mouth and tail in audits and clips. */
  allowBody?: true
  /** Character state key when this clip fills an item state. */
  state?: string
  /** Plan index that must finish first; unlike refFrom it does not change the reference. */
  after?: number
}

export interface AttemptPlan {
  portraitFile: string
  actions: PlanAction[]
  /** Background state run for a minted character item. */
  itemId?: string
  /** Shared clip row a potion job settles. */
  reuseId?: string
}

/** Plans saved before `tail` existed still say which clips loop through `state`. */
function tailOf(action: PlanAction): MotionTail {
  if (action.tail !== undefined) return action.tail
  return action.state === 'idle' || action.state === 'working' ? 'loop' : 'once'
}

export interface AttemptRow {
  id: string
  order_id: string | null
  potion_id: string | null
  user_id: string
  ordinal: number
  run: number
  charged: number
  charged_bound: number
  charged_tradable: number
  plan: string
  planned: number
  state: 'running' | 'assembling' | 'done' | 'failed'
  check_result: string | null
  result_files: string | null
  error_category: string | null
  error: string | null
  created_at: number
  finished_at: number | null
}

export interface JobRow {
  id: string
  attempt_id: string
  order_id: string | null
  pet_id: string
  action_index: number
  run: number
  action_name: string
  motion: string
  duration_sec: number
  prompt: string
  seed: string
  portrait_file: string
  kind: 'video' | 'image'
  ref_file_id: string | null
  ref_extra_file_id: string | null
  ref_photo_file_id: string | null
  ref_from: number | null
  depends_on: string | null
  audit: number
  check_fails: number
  retry_at: number | null
  backend_id: string | null
  frame_tries: number
  quality_tries: number
  frame_check: string | null
  audit_result: string | null
  frame_thumb_file_id: string | null
  remote_id: string | null
  state: 'queued' | 'dispatched' | 'running' | 'done' | 'failed' | 'cancelled'
  attempts: number
  progress: number
  eta_seconds: number | null
  error_category: string | null
  error: string | null
  file_id: string | null
  preview_file_id: string | null
  cover_file_id: string | null
  detail_file_id: string | null
  small_file_id: string | null
  preview_small_file_id: string | null
  created_at: number
  dispatched_at: number | null
  started_at: number | null
  finished_at: number | null
}

export interface BackendRow {
  id: string
  label: string
  kind: 'video' | 'image'
  online: boolean
  reason?: string
  lastOnlineAt: string | null
}

export interface AttemptFinalizer {
  finish(attemptId: string): Promise<void>
  /** Startup reconciliation for orders and potions a crash left mid-flight. */
  settleOrphans?(): void
  /** `finish` threw: settle the order and potion without a result. */
  aborted?(attemptId: string): Promise<void> | void
  /** Portrait audit for image jobs; absent means every image passes. */
  imageCheck?(job: JobRow, fileId: string): Promise<CheckResult>
  /** A clip landed: the finalizer may publish it before the attempt ends. */
  jobDone?(job: JobRow): Promise<void>
}

type AnyBackend = VideoBackend | ImageBackend

/**
 * One loop owns dispatch, polling and assembly. All state is in SQLite so a
 * restart resumes; requests never hold the connection while a job runs.
 * Image and video jobs share one queue and are serialized per device.
 */
export class GenScheduler {
  readonly db: Db
  readonly pool: HealthPool<GenBackendConfig, VideoBackend>
  readonly imagePool: HealthPool<ImageBackendConfig, ImageBackend>
  readonly media: MintMedia
  readonly #now: () => number
  #busy = false
  #probing: Promise<void> | undefined
  #started = false
  readonly #wake = new DueTimer(() => {
    void this.tick().finally(() => this.#arm())
  })
  /** When each queued job's backends were first seen unreachable; a busy-but-live backend resets it. */
  readonly #offlineSince = new Map<string, number>()
  finalizer?: AttemptFinalizer
  readonly listeners = new Set<() => void>()
  /** Affected users for a change hint; results are reused for one second. */
  onChange?: (userIds: string[]) => void
  #ownersAt = 0
  #owners: string[] = []
  readonly #samples = new Map<string, { duration: number; seconds: number }[]>()
  readonly #foreign = new Map<string, string[]>()
  readonly #collecting = new Set<string>()
  /** Slow image submits and finalizers run off the tick loop. */
  readonly #tasks = new Set<Promise<void>>()
  readonly #inflight = new Set<string>()
  readonly #frameGate: boolean

  constructor(input: { db: Db; pool: HealthPool<GenBackendConfig, VideoBackend>; imagePool: HealthPool<ImageBackendConfig, ImageBackend>; media: MintMedia; frameGate?: boolean; now?: () => number }) {
    this.db = input.db
    this.pool = input.pool
    this.imagePool = input.imagePool
    this.media = input.media
    this.#frameGate = input.frameGate ?? true
    this.#now = input.now ?? Date.now
  }

  now(): number {
    return this.#now()
  }

  attempt(id: string): AttemptRow | undefined {
    return this.db.raw.prepare('SELECT * FROM mint_attempts WHERE id = ?').get(id) as unknown as AttemptRow | undefined
  }

  jobs(attemptId: string): JobRow[] {
    return this.db.raw.prepare('SELECT * FROM gen_jobs WHERE attempt_id = ? ORDER BY action_index').all(attemptId) as unknown as JobRow[]
  }

  plan(row: AttemptRow): AttemptPlan {
    return JSON.parse(row.plan) as AttemptPlan
  }

  #tx<T>(work: () => T): T {
    this.db.raw.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.db.raw.exec('COMMIT')
      return result
    } catch (error) {
      this.db.raw.exec('ROLLBACK')
      throw error
    }
  }

  #changed(): void {
    if (!this.db.open) return
    for (const listener of this.listeners) listener()
    if (this.#started && !this.#busy) this.#wake.in(0)
    if (!this.onChange) return
    const now = this.now()
    if (now - this.#ownersAt > 1_000) {
      this.#ownersAt = now
      this.#owners = (this.db.raw.prepare("SELECT DISTINCT user_id FROM mint_attempts WHERE state IN ('running', 'assembling')").all() as unknown as { user_id: string }[]).map((row) => row.user_id)
    }
    if (this.#owners.length > 0) this.onChange(this.#owners)
  }

  /** Runs slow work off the tick; the key keeps one copy in flight. */
  #spawn(key: string, work: () => Promise<void>): boolean {
    if (this.#inflight.has(key)) return false
    this.#inflight.add(key)
    const task = work()
      .catch((error: unknown) => console.error('[gen] background job failed', error))
      .finally(() => {
        this.#inflight.delete(key)
        this.#tasks.delete(task)
        this.#changed()
      })
    this.#tasks.add(task)
    return true
  }

  /** Route handlers announce state they changed themselves (abandon, confirm). */
  notify(): void {
    this.#changed()
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    if (this.#started) this.#wake.in(0)
    return () => {
      this.listeners.delete(listener)
      this.#arm()
    }
  }

  /** plan index of the job, in this run, that produces action at `index`. */
  #jobAt(attempt: AttemptRow, index: number): JobRow | undefined {
    return this.db.raw
      .prepare('SELECT * FROM gen_jobs WHERE attempt_id = ? AND action_index = ? AND run = ?')
      .get(attempt.id, index, attempt.run) as unknown as JobRow | undefined
  }

  /**
   * The still this clip is animated from: an explicit reference, the portrait
   * an appearance job produced, or the plan's own portrait.
   */
  #portraitPath(job: JobRow, attempt: AttemptRow): string | undefined {
    const fileId = job.ref_file_id
      ?? (job.ref_from === null ? undefined : this.#jobAt(attempt, job.ref_from)?.file_id)
      ?? job.portrait_file
    return this.media.file(fileId)?.path
  }

  createAttempt(input: { orderId?: string | null; potionId?: string | null; userId: string; ordinal: number; plan: AttemptPlan; charged?: { bound: number; tradable: number } }): AttemptRow {
    const id = randomUUID()
    this.#tx(() => {
      this.db.raw
        .prepare('INSERT INTO mint_attempts (id, order_id, potion_id, user_id, ordinal, run, charged, charged_bound, charged_tradable, plan, state, created_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)')
        .run(id, input.orderId ?? null, input.potionId ?? null, input.userId, input.ordinal,
          (input.charged?.bound ?? 0) + (input.charged?.tradable ?? 0) > 0 ? 1 : 0,
          input.charged?.bound ?? 0, input.charged?.tradable ?? 0, JSON.stringify(input.plan), 'running', this.now())
      const plan = input.plan
      for (let index = 0; index < plan.actions.length; index += 1) this.#insert(input.userId, this.attempt(id)!, plan, index)
    })
    return this.attempt(id)!
  }

  /** Inserts one planned job; returns the existing row when already queued. */
  #insert(userId: string, attempt: AttemptRow, plan: AttemptPlan, actionIndex: number): string {
    void userId
    const existing = this.#jobAt(attempt, actionIndex)
    if (existing) return existing.id
    const action = plan.actions[actionIndex]!
    const jobId = randomUUID()
    const after = action.after ?? action.refFrom
    const depends = after === undefined ? undefined : this.#jobAt(attempt, after)?.id
    const tail = tailOf(action)
    this.db.raw
      .prepare(
        `INSERT INTO gen_jobs (id, attempt_id, order_id, pet_id, action_index, run, action_name, motion, duration_sec, prompt, seed, portrait_file,
           kind, ref_file_id, ref_extra_file_id, ref_photo_file_id, ref_from, depends_on, audit, state, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?)`,
      )
      .run(
        jobId,
        attempt.id,
        attempt.order_id,
        action.petId,
        actionIndex,
        attempt.run,
        action.name,
        action.motion,
        action.durationSec,
        action.kind === 'image' ? action.motion : finalPrompt(action.motion, tail, action.allowBody === true),
        String(randomInt(1, 2_147_483_647)),
        plan.portraitFile,
        action.kind ?? 'video',
        action.refFile ?? (action.refFrom === undefined ? plan.portraitFile : null),
        action.refExtraFile ?? null,
        action.refPhoto ?? null,
        action.refFrom ?? null,
        depends ?? null,
        action.audit === true ? 1 : 0,
        this.now(),
      )
    return jobId
  }

  /** Queues one action of the attempt's plan; a second call is a no-op. */
  enqueue(attemptId: string, actionIndex: number): string {
    const attempt = this.attempt(attemptId)
    if (!attempt || attempt.state !== 'running') throw new Error('attempt is not running')
    const plan = this.plan(attempt)
    if (!plan.actions[actionIndex]) throw new Error(`action ${actionIndex} is not in the plan`)
    const id = this.#insert(attempt.user_id, attempt, plan, actionIndex)
    this.#changed()
    return id
  }

  /** The owner released a blocked portrait: cancelled actions run again. */
  resume(attemptId: string): number {
    const changed = this.db.raw
      .prepare("UPDATE gen_jobs SET state = 'queued', error = NULL, error_category = NULL, finished_at = NULL WHERE attempt_id = ? AND state = 'cancelled'")
      .run(attemptId).changes
    const added = this.enqueueMissing(attemptId)
    this.#changed()
    return Number(changed) + added
  }

  /** Recovery/retry path: fill in every action of this run that has no job. */
  enqueueMissing(attemptId: string): number {
    const attempt = this.attempt(attemptId)
    if (!attempt) return 0
    const before = this.jobs(attemptId).filter((job) => job.state !== 'cancelled').length
    const plan = this.plan(attempt)
    for (let index = 0; index < plan.actions.length; index += 1) this.enqueue(attemptId, index)
    return this.jobs(attemptId).filter((job) => job.state !== 'cancelled').length - before
  }

  start(): void {
    this.#started = true
    this.recover()
    this.#wake.in(0)
  }

  stop(): void {
    this.#started = false
    this.#wake.cancel()
  }

  get armed(): boolean {
    return this.#wake.armed
  }

  /** True while a job runs or an open queue page needs backend health. */
  #hasWork(): boolean {
    if (!this.db.open) return false
    if (this.listeners.size > 0) return true
    const job = this.db.raw.prepare("SELECT 1 FROM gen_jobs WHERE state IN ('queued', 'dispatched', 'running') LIMIT 1").get()
    if (job) return true
    return this.db.raw.prepare("SELECT 1 FROM mint_attempts WHERE state = 'assembling' LIMIT 1").get() !== undefined
  }

  /** Wake now (enqueue, admin probe) even if the loop was asleep. */
  wake(): void {
    this.#wake.in(0)
  }

  /** A tick just ran: keep polling only while there is work or a watcher. */
  #arm(): void {
    if (!this.db.open) {
      this.#wake.cancel()
      return
    }
    if (this.#started && this.#hasWork()) this.#wake.in(TICK_MS)
    else this.#wake.cancel()
  }

  /** Waits for a running tick to finish; false means the deadline cut it off. */
  async drain(ms: number): Promise<boolean> {
    const until = Date.now() + ms
    while ((this.#busy || this.#tasks.size > 0) && Date.now() < until) {
      const { promise, resolve } = Promise.withResolvers<void>()
      setTimeout(resolve, 50)
      await promise
    }
    return !this.#busy && this.#tasks.size === 0
  }

  recover(): void {
    const backendIds = new Set([...this.pool.list(), ...this.imagePool.list()].map((backend) => backend.id))
    const live = this.db.raw
      .prepare("SELECT * FROM gen_jobs WHERE state IN ('dispatched', 'running')")
      .all() as unknown as JobRow[]
    for (const job of live) {
      if (job.remote_id !== null && job.backend_id !== null && backendIds.has(job.backend_id)) continue
      this.db.raw.prepare("UPDATE gen_jobs SET state = 'queued', backend_id = NULL, remote_id = NULL WHERE id = ?").run(job.id)
    }
    const assembling = this.db.raw.prepare("SELECT * FROM mint_attempts WHERE state = 'assembling'").all() as unknown as AttemptRow[]
    for (const attempt of assembling) {
      this.db.raw.prepare("UPDATE mint_attempts SET state = 'running' WHERE id = ?").run(attempt.id)
    }
    const unknown = this.db.raw
      .prepare("SELECT * FROM mint_attempts WHERE state = 'running' AND planned = 0")
      .all() as unknown as AttemptRow[]
    for (const attempt of unknown) {
      this.enqueueMissing(attempt.id)
      this.db.raw.prepare('UPDATE mint_attempts SET planned = 1 WHERE id = ?').run(attempt.id)
    }
    this.finalizer?.settleOrphans?.()
  }

  async tick(): Promise<void> {
    if (this.#busy) return
    this.#busy = true
    try {
      const before = new Map([...this.pool.list(), ...this.imagePool.list()].map((backend) => [backend.id, this.pool.cachedHealth(backend.id) || this.imagePool.cachedHealth(backend.id)]))
      await Promise.all([this.pool.probe(), this.imagePool.probe()])
      const after = [...this.pool.list(), ...this.imagePool.list()].some((backend) => before.get(backend.id) !== (this.pool.cachedHealth(backend.id) || this.imagePool.cachedHealth(backend.id)))
      if (after) this.#changed()
      await this.#pollRunning()
      await this.#dispatch()
      await this.#finishReady()
    } catch (error) {
      console.error('[gen] scheduler tick failed', error)
    } finally {
      this.#busy = false
      this.#arm()
    }
  }

  #backend(id: string | null): AnyBackend | undefined {
    return id === null ? undefined : (this.pool.get(id) ?? this.imagePool.get(id))
  }

  /** Admin reconnect: probe every backend now, then wake the streams. */
  probeNow(): Promise<void> {
    this.#probing ??= (async () => {
      await Promise.all([this.pool.probe(true), this.imagePool.probe(true)])
      this.#changed()
    })().finally(() => {
      this.#probing = undefined
    })
    return this.#probing
  }

  /** Every configured backend with its health and last contact, for admins. */
  backendRows(): BackendRow[] {
    return [...this.pool.list(), ...this.imagePool.list()].map((backend) => {
      const kind = this.imagePool.get(backend.id) === undefined ? ('video' as const) : ('image' as const)
      const health = kind === 'video' ? this.pool.status(backend.id) : this.imagePool.status(backend.id)
      return {
        id: backend.id,
        label: backend.label,
        kind,
        online: health.online,
        ...(health.online ? {} : { reason: health.reason ?? '连不上' }),
        lastOnlineAt: health.lastOnlineAt === null ? null : new Date(health.lastOnlineAt).toISOString(),
      }
    })
  }

  #healthy(id: string): boolean {
    return this.pool.cachedHealth(id) || this.imagePool.cachedHealth(id)
  }

  #online(kind: 'video' | 'image'): boolean {
    return (kind === 'image' ? this.imagePool.list() : this.pool.list()).some((backend) => this.#healthy(backend.id))
  }

  #deviceOf(backendId: string): string | undefined {
    return this.#backend(backendId)?.device
  }

  #orderClosed(orderId: string | null): boolean {
    if (orderId === null) return false
    const row = this.db.raw.prepare('SELECT status FROM mint_orders WHERE id = ?').get(orderId) as { status: string } | undefined
    return row?.status === 'abandoned' || row?.status === 'minted'
  }

  /** Drops a stored file nobody else points at (a draft or item keeps its own). */
  async #forgetUnclaimed(fileId: string): Promise<void> {
    const row = this.media.file(fileId)
    if (!row || row.item_id !== null || row.draft_id !== null) return
    await this.media.forget(row).catch(() => undefined)
  }

  /** The order closed mid-flight: no draft, no redraw, no leftover sizes. */
  async #cancelJob(job: JobRow, why: string): Promise<void> {
    for (const fileId of [job.file_id, job.preview_file_id, job.cover_file_id, job.detail_file_id, job.small_file_id, job.preview_small_file_id]) {
      if (fileId !== null) await this.#forgetUnclaimed(fileId)
    }
    this.db.raw
      .prepare(
        `UPDATE gen_jobs SET state = 'cancelled', file_id = NULL, preview_file_id = NULL, cover_file_id = NULL,
           detail_file_id = NULL, small_file_id = NULL, preview_small_file_id = NULL, error = ?, finished_at = ?
         WHERE id = ? AND state != 'done'`,
      )
      .run(why, this.now(), job.id)
    this.#changed()
  }

  async #dispatch(): Promise<void> {
    const queued = this.db.raw
      .prepare("SELECT * FROM gen_jobs WHERE state = 'queued' AND (retry_at IS NULL OR retry_at <= ?) ORDER BY created_at")
      .all(this.now()) as unknown as JobRow[]
    if (queued.length === 0) return
    const unreachable = new Set<string>()
    for (const backend of this.pool.list()) {
      this.#foreign.delete(backend.id)
      if (!this.#healthy(backend.id)) {
        unreachable.add(backend.id)
        continue
      }
      // No answer is not an empty queue: keep this backend out of this round.
      const foreign = await backend.foreignQueue().catch(() => undefined)
      if (foreign) this.#foreign.set(backend.id, foreign)
      else unreachable.add(backend.id)
    }
    for (const backend of this.imagePool.list()) {
      if (!this.#healthy(backend.id)) unreachable.add(backend.id)
    }
    const active = this.db.raw
      .prepare("SELECT backend_id, COUNT(*) AS n FROM gen_jobs WHERE state IN ('dispatched', 'running') AND backend_id IS NOT NULL GROUP BY backend_id")
      .all() as unknown as { backend_id: string; n: number }[]
    const used = new Map(active.map((row) => [row.backend_id, row.n]))
    const busyDevices = new Set<string>()
    for (const row of active) {
      const device = this.#deviceOf(row.backend_id)
      if (device) busyDevices.add(device)
    }

    for (const job of queued) {
      if (this.#orderClosed(job.order_id)) {
        await this.#cancelJob(job, '单子已经关了')
        continue
      }
      // A job behind an unfinished portrait is not waiting on the network yet.
      let readySince = job.created_at
      if (job.depends_on !== null) {
        const dependency = this.db.raw.prepare('SELECT state, finished_at FROM gen_jobs WHERE id = ?').get(job.depends_on) as { state: string; finished_at: number | null } | undefined
        if (dependency?.state === 'failed' || dependency?.state === 'cancelled') {
          this.db.raw.prepare("UPDATE gen_jobs SET state = 'cancelled', finished_at = ? WHERE id = ? AND state = 'queued'").run(this.now(), job.id)
          this.#changed()
          continue
        }
        if (dependency?.state !== 'done') continue
        readySince = dependency.finished_at ?? job.created_at
      }
      if (this.#online(job.kind)) {
        this.#offlineSince.delete(job.id)
      } else {
        const since = this.#offlineSince.get(job.id) ?? Math.max(readySince, this.now())
        this.#offlineSince.set(job.id, since)
        if (this.now() - since > OFFLINE_FAIL_MS) {
          this.#offlineSince.delete(job.id)
          await this.#fail(job.id, 'backend_unavailable', '所有生成机器离线太久')
          continue
        }
      }
      const backend = this.#pick(job, used, unreachable, busyDevices)
      if (!backend) continue
      const attempts = job.attempts + 1
      // The row may have been cancelled while an earlier submit was in flight.
      const claimed = this.#tx(() => {
        return this.db.raw
          .prepare("UPDATE gen_jobs SET state = 'dispatched', backend_id = ?, attempts = ?, dispatched_at = ? WHERE id = ? AND state = 'queued'")
          .run(backend.id, attempts, this.now(), job.id).changes
      })
      if (claimed === 0) continue
      if (job.kind === 'image') this.db.raw.prepare('UPDATE gen_jobs SET started_at = ? WHERE id = ?').run(this.now(), job.id)
      used.set(backend.id, (used.get(backend.id) ?? 0) + 1)
      busyDevices.add(backend.device)
      this.#changed()
      const references = this.#references(job)
      if (references.length === 0) {
        // A missing reference cannot fix itself by moving machines.
        await this.#fail(job.id, 'generator_failed', job.kind === 'image' ? '参考图文件不在了' : '定妆图文件不在了')
        continue
      }
      if (job.kind === 'image') {
        if (!this.#spawn(job.id, () => this.#submitImage(job, backend as ImageBackend, references))) {
          // The previous submit is still finishing; hand the claim back.
          this.db.raw.prepare("UPDATE gen_jobs SET state = 'queued', backend_id = NULL, attempts = MAX(attempts - 1, 0) WHERE id = ? AND state = 'dispatched'").run(job.id)
        }
      } else await this.#submitVideo(job, backend as VideoBackend, references[0]!)
    }
  }

  /** The images a job works from: explicit refs, the dependency's output, or the portrait. */
  #references(job: JobRow): GenFile[] {
    let fileId = job.ref_file_id
    if (fileId === null && job.ref_from !== null) {
      const source = this.db.raw
        .prepare('SELECT file_id FROM gen_jobs WHERE attempt_id = ? AND action_index = ? AND run = ?')
        .get(job.attempt_id, job.ref_from, job.run) as { file_id: string | null } | undefined
      fileId = source?.file_id ?? null
    }
    const primary = this.media.file(fileId ?? job.portrait_file)
    if (!primary) return []
    const extra = job.ref_extra_file_id === null ? undefined : this.media.file(job.ref_extra_file_id)
    const photo = job.ref_photo_file_id === null ? undefined : this.media.file(job.ref_photo_file_id)
    if (job.ref_photo_file_id !== null && !photo) return []
    return [primary, ...(extra === undefined ? [] : [extra]), ...(photo === undefined ? [] : [photo])]
  }

  #pick(job: JobRow, used: Map<string, number>, unreachable: Set<string>, busyDevices: Set<string>): AnyBackend | undefined {
    const pool = job.kind === 'image' ? this.imagePool.list() : this.pool.list()
    const candidates = pool.filter((backend) => {
      if (!this.#healthy(backend.id) || unreachable.has(backend.id)) return false
      if ((used.get(backend.id) ?? 0) >= backend.maxConcurrent) return false
      if (busyDevices.has(backend.device)) return false
      if (job.kind === 'video' && !(this.#foreign.get(backend.id) ?? []).every((id) => this.#ours(id))) return false
      return true
    })
    const tried = new Set(
      (this.db.raw.prepare('SELECT DISTINCT backend_id FROM gen_job_tries WHERE job_id = ?').all(job.id) as unknown as { backend_id: string | null }[])
        .map((row) => row.backend_id)
        .filter((id): id is string => id !== null),
    )
    return candidates.find((backend) => !tried.has(backend.id)) ?? candidates[0]
  }

  #ours(remoteId: string): boolean {
    return this.db.raw.prepare("SELECT 1 FROM gen_jobs WHERE remote_id = ? AND state IN ('dispatched', 'running')").get(remoteId) !== undefined
  }

  async #submitVideo(job: JobRow, backend: VideoBackend, reference: GenFile): Promise<void> {
    if (!Number.isInteger(job.duration_sec) || job.duration_sec < MIN_ACTION_SEC || job.duration_sec > MAX_ACTION_SEC) {
      await this.#fail(job.id, 'generator_failed', `时长要是 ${MIN_ACTION_SEC}–${MAX_ACTION_SEC} 秒的整数，这单是 ${job.duration_sec} 秒`)
      return
    }
    try {
      const submitted = await backend.submit({ prompt: job.prompt, durationSec: job.duration_sec, seed: job.seed, portrait: reference.path })
      this.db.raw
        .prepare("UPDATE gen_jobs SET remote_id = ?, state = 'running', started_at = ? WHERE id = ? AND state = 'dispatched'")
        .run(submitted.remoteId, this.now(), job.id)
      this.#changed()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (error instanceof TransportError) await this.#retry(job.id, 'backend_unavailable', message)
      else await this.#fail(job.id, 'generator_failed', message)
    }
  }

  async #submitImage(job: JobRow, backend: ImageBackend, references: GenFile[]): Promise<void> {
    let result: ImageResult
    try {
      const images = await Promise.all(references.map(async (reference) => ({ name: reference.name, mime: reference.mime, bytes: await this.media.read(reference) })))
      result = await backend.edit(images, job.prompt, { width: 1024, height: 1024, seed: job.seed })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (error instanceof GpuBusyError) await this.#wait(job.id, message, error.retryAfterMs)
      else if (error instanceof TransportError) await this.#retry(job.id, 'backend_unavailable', message)
      else await this.#fail(job.id, 'generator_failed', message)
      return
    }
    const meta = {
      name: `${job.action_index + 1}-${job.kind}.png`,
      mime: 'image/png',
      ...(job.order_id === null ? {} : { orderId: job.order_id }),
      ...(job.pet_id === '' ? {} : { petId: job.pet_id }),
    }
    let stored: { clean: GenFile; preview: GenFile }
    try {
      stored = await this.media.storeImage(result.bytes, meta)
    } catch (error) {
      await this.#fail(job.id, 'generator_failed', `存图失败：${error instanceof Error ? error.message : String(error)}`)
      return
    }
    let derived: { detail: GenFile; small: GenFile; previewSmall: GenFile }
    try {
      derived = await this.media.deriveImage(stored.clean, stored.preview, meta)
    } catch (error) {
      await this.media.forget(stored.preview)
      await this.media.forget(stored.clean)
      await this.#fail(job.id, 'generator_failed', `派生图失败：${error instanceof Error ? error.message : String(error)}`)
      return
    }
    if (this.#orderClosed(job.order_id)) {
      for (const file of [stored.preview, stored.clean, derived.detail, derived.small, derived.previewSmall]) await this.media.forget(file)
      await this.#cancelJob(job, '单子已经关了')
      return
    }
    const verdict = (await this.finalizer?.imageCheck?.(job, derived.detail.id).catch((error: unknown): CheckResult => ({ ok: false, issues: [String(error)] }))) ?? { ok: true, issues: [] }
    this.db.raw.prepare('UPDATE gen_jobs SET audit_result = ? WHERE id = ?').run(JSON.stringify(verdict), job.id)
    if (this.#orderClosed(job.order_id)) {
      for (const file of [stored.preview, stored.clean, derived.detail, derived.small, derived.previewSmall]) await this.media.forget(file)
      await this.#cancelJob(job, '单子已经关了')
      return
    }
    // An unavailable audit is reported upstream; the picture itself is fine.
    if (!verdict.ok && verdict.upstream === undefined) {
      if (job.frame_thumb_file_id === null) {
        const preview = this.media.file(stored.preview.id)
        if (preview) {
          const thumb = await this.media.storeBytes(await readFile(preview.path), { name: 'frame.png', mime: 'image/png', ...(job.order_id === null ? {} : { orderId: job.order_id }) })
          this.db.raw.prepare('UPDATE gen_jobs SET frame_thumb_file_id = ? WHERE id = ?').run(thumb.id, job.id)
        }
      }
      const limit = verdict.retryLimit ?? 2
      const capped = this.qualityUsed(job.attempt_id) >= MAX_QUALITY_REDRAWS
      if (job.check_fails < limit && !capped) {
        for (const file of [stored.preview, stored.clean, derived.detail, derived.small, derived.previewSmall]) await this.media.forget(file)
        this.#tx(() => {
          this.db.raw.prepare('INSERT INTO gen_job_tries (job_id, backend_id, error_category, error, created_at) VALUES (?, ?, ?, ?, ?)').run(job.id, job.backend_id, 'check_failed', verdict.issues.join('；').slice(0, 500), this.now())
          this.db.raw
            .prepare("UPDATE gen_jobs SET state = 'queued', backend_id = NULL, remote_id = NULL, progress = 0, attempts = MAX(attempts - 1, 0), check_fails = check_fails + 1, seed = ?, error = ?, finished_at = NULL WHERE id = ?")
            .run(String(randomInt(1, 2_147_483_647)), `图片审核没过（第 ${job.check_fails + 1} 次重画）：${verdict.issues.join('；')}`.slice(0, 500), job.id)
        })
        this.#changed()
        return
      }
      const message = `${capped ? `图片审核没过（本版后台重画到上限 ${MAX_QUALITY_REDRAWS} 次）` : `图片审核没过（重画 ${limit} 次仍没过）`}：${verdict.issues.join('；')}`
      const attempt = this.attempt(job.attempt_id)
      const portrait = attempt !== undefined && job.order_id !== null && this.plan(attempt).actions[job.action_index]?.auditKind === 'portrait'
      if (portrait) {
        // The owner gets the last word on a blocked portrait; keep the picture.
        this.db.raw
          .prepare(
            `UPDATE gen_jobs SET file_id = ?, preview_file_id = ?, cover_file_id = ?, detail_file_id = ?, small_file_id = ?,
               preview_small_file_id = ?, seed = ? WHERE id = ?`,
          )
          .run(stored.clean.id, stored.preview.id, stored.clean.id, derived.detail.id, derived.small.id, derived.previewSmall.id, result.seed ?? job.seed, job.id)
        await this.#fail(job.id, 'portrait_release', message)
        return
      }
      for (const file of [stored.preview, stored.clean, derived.detail, derived.small, derived.previewSmall]) await this.media.forget(file)
      await this.#fail(job.id, 'image_audit', message)
      return
    }
    this.db.raw
      .prepare("UPDATE gen_jobs SET state = 'done', progress = 100, file_id = ?, preview_file_id = ?, cover_file_id = ?, detail_file_id = ?, small_file_id = ?, preview_small_file_id = ?, seed = ?, finished_at = ? WHERE id = ?")
      .run(stored.clean.id, stored.preview.id, stored.clean.id, derived.detail.id, derived.small.id, derived.previewSmall.id, result.seed ?? job.seed, this.now(), job.id)
    this.#samplesFor(backend.id).push({ duration: 0, seconds: Math.max(1, Math.round((this.now() - (job.started_at ?? this.now())) / 1000)) })
    this.#changed()
    await this.finalizer?.jobDone?.(job).catch(() => undefined)
  }

  async #pollRunning(): Promise<void> {
    const rows = this.db.raw
      .prepare("SELECT * FROM gen_jobs WHERE kind = 'video' AND state IN ('dispatched', 'running') AND remote_id IS NOT NULL")
      .all() as unknown as JobRow[]
    for (const job of rows) {
      if (this.#orderClosed(job.order_id)) {
        await this.#cancelJob(job, '单子已经关了')
        continue
      }
      // A slow store keeps the row in `running`; do not poll it twice.
      if (this.#collecting.has(job.id)) continue
      const backend = job.backend_id === null ? undefined : this.pool.get(job.backend_id)
      if (!backend) {
        await this.#retry(job.id, 'backend_unavailable', '后端已从配置里去掉')
        continue
      }
      const timeoutMs = JOB_TIMEOUT_BASE_MS + job.duration_sec * JOB_TIMEOUT_PER_SEC_MS
      let polled: PollResult
      try {
        polled = await backend.poll(job.remote_id!)
      } catch (error) {
        if (error instanceof BackendError) await this.#fail(job.id, 'generator_failed', error.message)
        else await this.#retry(job.id, 'backend_unavailable', error instanceof Error ? error.message : String(error))
        continue
      }
      if (polled.state === 'failed') {
        await this.#fail(job.id, 'generator_failed', polled.error ?? '后端报作业失败')
        continue
      }
      // A finished clip wins over the timeout: the render is already usable.
      if (polled.state === 'done') {
        await this.#collect(job, backend, polled)
        continue
      }
      // Only decided after a successful poll, so a finished clip is not thrown away.
      if (job.started_at !== null && this.now() - job.started_at > timeoutMs) {
        await this.#fail(job.id, 'generator_failed', '作业超时')
        continue
      }
      if (polled.progress !== job.progress || polled.etaSeconds !== job.eta_seconds) {
        this.db.raw
          .prepare('UPDATE gen_jobs SET progress = ?, eta_seconds = ? WHERE id = ?')
          .run(polled.progress, polled.etaSeconds, job.id)
        this.#changed()
      }
    }
  }

  async #collect(job: JobRow, backend: VideoBackend, polled: PollResult): Promise<void> {
    if (this.#collecting.has(job.id)) return
    this.#collecting.add(job.id)
    // Private per-job directory: the name is predictable, the contents are not
    // ours to expose to other local users.
    const dir = await mkdtemp(path.join(os.tmpdir(), 'mint-'))
    const tmp = path.join(dir, `${job.action_index + 1}.mp4`)
    try {
      try {
        await backend.fetch(job.remote_id!, polled.videoUrl, tmp)
      } catch (error) {
        // 4xx from the storage host does not get better on another machine.
        if (error instanceof BackendError) await this.#fail(job.id, 'generator_failed', error.message)
        else await this.#retry(job.id, 'backend_unavailable', error instanceof Error ? error.message : String(error))
        return
      }
      if (this.#orderClosed(job.order_id)) {
        await this.#cancelJob(job, '单子已经关了')
        return
      }
      // The picture must stay this character. A wrong cut gets one new seed.
      const attempt = this.attempt(job.attempt_id)
      const portrait = attempt ? this.#portraitPath(job, attempt) : undefined
      let verdict: FrameVerdict | undefined
      if (portrait && this.#frameGate) {
        try {
          verdict = await checkFrames(tmp, portrait)
        } catch (error) {
          // A broken check must not cost the clip.
          this.db.raw.prepare('UPDATE gen_jobs SET frame_check = ? WHERE id = ?').run(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }), job.id)
        }
      }
      if (verdict) {
        this.db.raw.prepare('UPDATE gen_jobs SET frame_check = ? WHERE id = ?').run(JSON.stringify({ worst: verdict.worst, frames: verdict.frames }), job.id)
        if (!verdict.ok) {
          const worst = verdict.worst
          const detail = `画面和定妆图差太远（背景差 ${worst.background.toFixed(2)}、颜色差 ${worst.color.toFixed(1)}、结构 ${worst.grey.toFixed(2)}）`
          if (job.frame_thumb_file_id === null && verdict.frameAt !== undefined) {
            const thumb = path.join(dir, 'frame.jpg')
            try {
              await this.media.frame(tmp, verdict.frameAt, thumb)
              const stored = await this.media.storeBytes(await readFile(thumb), {
                name: 'frame.jpg',
                mime: 'image/jpeg',
                ...(job.order_id === null ? {} : { orderId: job.order_id }),
              })
              this.db.raw.prepare('UPDATE gen_jobs SET frame_thumb_file_id = ? WHERE id = ?').run(stored.id, job.id)
            } catch {
              // The score text still explains the failure without a still.
            }
          }
          const capped = this.qualityUsed(job.attempt_id) >= MAX_QUALITY_REDRAWS
          if (job.frame_tries < 1 && !capped) {
            // Give the dispatch attempt back: this is a quality re-roll.
            this.db.raw
              .prepare("UPDATE gen_jobs SET state = 'queued', backend_id = NULL, remote_id = NULL, progress = 0, eta_seconds = NULL, attempts = MAX(attempts - 1, 0), frame_tries = frame_tries + 1, seed = ?, error = ? WHERE id = ?")
              .run(String(randomInt(1, 2_147_483_647)), detail, job.id)
            this.#changed()
            return
          }
          await this.#fail(job.id, 'frame_off', `生成的画面跑偏了：${detail}${capped ? `（本版后台重画到上限 ${MAX_QUALITY_REDRAWS} 次）` : ''}`)
          return
        }
      }
      const delivered = path.join(dir, 'delivered.mp4')
      const action = attempt ? this.plan(attempt).actions[job.action_index] : undefined
      try {
        if (action && tailOf(action) === 'loop') await makeLoop(tmp, delivered)
        else await makeOnce(tmp, delivered)
      } catch (error) {
        await this.#fail(job.id, 'generator_failed', `成片处理失败：${error instanceof Error ? error.message : String(error)}`)
        return
      }
      let stored
      try {
        stored = await this.media.storeVideo(delivered, {
          name: `${job.action_index + 1}.mp4`,
          mime: 'video/mp4',
          ...(job.order_id === null ? {} : { orderId: job.order_id }),
          ...(job.pet_id === '' ? {} : { petId: job.pet_id }),
        })
      } catch (error) {
        // Storage trouble must fail this job, never escape into tick().
        await this.#fail(job.id, 'generator_failed', `存片失败：${error instanceof Error ? error.message : String(error)}`)
        return
      }
      if (this.#orderClosed(job.order_id)) {
        for (const file of [stored.clean, stored.preview, stored.cover]) await this.media.forget(file)
        await this.#cancelJob(job, '单子已经关了')
        return
      }
      this.db.raw
        .prepare("UPDATE gen_jobs SET state = 'done', progress = 100, file_id = ?, preview_file_id = ?, cover_file_id = ?, error = NULL, error_category = NULL, finished_at = ? WHERE id = ?")
        .run(stored.clean.id, stored.preview.id, stored.cover.id, this.now(), job.id)
      this.#samplesFor(backend.id).push({ duration: job.duration_sec, seconds: Math.max(1, Math.round((this.now() - (job.started_at ?? this.now())) / 1000)) })
      this.#changed()
      job.state = 'done'
      job.file_id = stored.clean.id
      job.cover_file_id = stored.cover.id
      await this.finalizer?.jobDone?.(job).catch(() => undefined)
    } finally {
      this.#collecting.delete(job.id)
      await rm(dir, { recursive: true, force: true })
    }
  }

  async #fail(jobId: string, category: string, message: string): Promise<void> {
    const job = this.db.raw.prepare('SELECT * FROM gen_jobs WHERE id = ?').get(jobId) as unknown as JobRow
    this.#tx(() => {
      this.db.raw.prepare('INSERT INTO gen_job_tries (job_id, backend_id, error_category, error, created_at) VALUES (?, ?, ?, ?, ?)').run(jobId, job.backend_id, category, message.slice(0, 500), this.now())
      this.db.raw.prepare("UPDATE gen_jobs SET state = 'failed', error_category = ?, error = ?, finished_at = ? WHERE id = ?").run(category, message.slice(0, 500), this.now(), jobId)
    })
    this.#changed()
  }

  async #retry(jobId: string, category: string, message: string): Promise<void> {
    const job = this.db.raw.prepare('SELECT * FROM gen_jobs WHERE id = ?').get(jobId) as unknown as JobRow
    if (job.backend_id) {
      if (this.pool.get(job.backend_id)) this.pool.invalidate(job.backend_id)
      else this.imagePool.invalidate(job.backend_id)
    }
    if (job.attempts >= MAX_JOB_ATTEMPTS) {
      await this.#fail(jobId, category, message)
      return
    }
    this.#tx(() => {
      this.db.raw.prepare('INSERT INTO gen_job_tries (job_id, backend_id, error_category, error, created_at) VALUES (?, ?, ?, ?, ?)').run(jobId, job.backend_id, category, message.slice(0, 500), this.now())
      this.db.raw
        .prepare("UPDATE gen_jobs SET state = 'queued', backend_id = NULL, remote_id = NULL, progress = 0, eta_seconds = NULL, error = ?, finished_at = NULL WHERE id = ?")
        .run(message.slice(0, 500), jobId)
    })
    this.#changed()
  }

  /** Busy card: back in the queue, attempts untouched, retry after the hint. */
  async #wait(jobId: string, message: string, retryAfterMs: number): Promise<void> {
    const job = this.db.raw.prepare('SELECT * FROM gen_jobs WHERE id = ?').get(jobId) as unknown as JobRow
    this.#tx(() => {
      this.db.raw.prepare('INSERT INTO gen_job_tries (job_id, backend_id, error_category, error, created_at) VALUES (?, ?, ?, ?, ?)').run(jobId, job.backend_id, 'gpu_busy', message.slice(0, 500), this.now())
      // The dispatch claimed one attempt; a busy card gives it back.
      this.db.raw
        .prepare("UPDATE gen_jobs SET state = 'queued', backend_id = NULL, remote_id = NULL, progress = 0, attempts = MAX(attempts - 1, 0), retry_at = ?, error = ? WHERE id = ?")
        .run(this.now() + retryAfterMs, message.slice(0, 500), jobId)
    })
    this.#changed()
  }

  /** Quality re-draws already spent by this whole version (all segments, images included). */
  qualityUsed(attemptId: string): number {
    const row = this.db.raw
      .prepare('SELECT COALESCE(SUM(frame_tries + quality_tries + check_fails), 0) AS used FROM gen_jobs WHERE attempt_id = ?')
      .get(attemptId) as { used: number }
    return row.used
  }

  /** One audit re-draw of a finished segment; separate from the frame-gate try. */
  async requeueQuality(job: JobRow, detail: string): Promise<boolean> {
    const current = this.db.raw.prepare('SELECT * FROM gen_jobs WHERE id = ?').get(job.id) as unknown as JobRow | undefined
    if (!current || current.quality_tries >= 1 || (current.state !== 'done' && current.state !== 'failed')) return false
    if (this.qualityUsed(job.attempt_id) >= MAX_QUALITY_REDRAWS) return false
    job = current
    const files = [job.file_id, job.preview_file_id, job.cover_file_id].flatMap((id) => (id === null ? [] : (this.media.file(id) ?? [])))
    // The columns reference gen_files, so clear them before deleting the rows.
    this.db.raw
      .prepare(
        `UPDATE gen_jobs SET state = 'queued', backend_id = NULL, remote_id = NULL, progress = 0, eta_seconds = NULL,
           attempts = MAX(attempts - 1, 0), quality_tries = quality_tries + 1, seed = ?, error = ?, error_category = NULL,
           finished_at = NULL, file_id = NULL, preview_file_id = NULL, cover_file_id = NULL, frame_thumb_file_id = NULL, frame_check = NULL
         WHERE id = ?`,
      )
      .run(String(randomInt(1, 2_147_483_647)), detail.slice(0, 500), job.id)
    for (const file of files) await this.media.forget(file).catch(() => undefined)
    this.#changed()
    return true
  }

  async #finishReady(): Promise<void> {
    const attempts = this.db.raw.prepare("SELECT * FROM mint_attempts WHERE state = 'running'").all() as unknown as AttemptRow[]
    for (const attempt of attempts) {
      // The agent may still be adding actions; only a finished plan counts.
      if (attempt.planned !== 1) continue
      const jobs = this.jobs(attempt.id)
      if (jobs.length === 0 || jobs.some((job) => !['done', 'failed', 'cancelled'].includes(job.state))) continue
      this.db.raw.prepare("UPDATE mint_attempts SET state = 'assembling' WHERE id = ? AND state = 'running'").run(attempt.id)
      this.#changed()
      const finalizer = this.finalizer
      // Audits and similarity calls can take minutes; the loop keeps polling.
      this.#spawn(`finish:${attempt.id}`, async () => {
        try {
          await finalizer?.finish(attempt.id)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          this.#tx(() => {
            this.db.raw.prepare("UPDATE mint_attempts SET state = 'failed', error_category = 'generator_failed', error = ?, finished_at = ? WHERE id = ?").run(message.slice(0, 500), this.now(), attempt.id)
          })
          // The finalizer settlements (order back to review, potion returned)
          // did not run; do them here so nothing stays claimed.
          await Promise.resolve(finalizer?.aborted?.(attempt.id)).catch(() => undefined)
        }
      })
    }
  }

  #samplesFor(backendId: string): { duration: number; seconds: number }[] {
    let rows = this.#samples.get(backendId)
    if (!rows) {
      rows = []
      this.#samples.set(backendId, rows)
    }
    return rows
  }

  /** Images have no duration; their median and the clip fit are kept apart. */
  estimateSeconds(backendId: string, durationSec: number): number {
    const rows = this.#samplesFor(backendId).slice(-12)
    if (durationSec === 0) {
      const seconds = rows.filter((row) => row.duration === 0).map((row) => row.seconds).sort((a, b) => a - b)
      return seconds.length === 0 ? 16 : seconds[Math.floor(seconds.length / 2)]!
    }
    const clips = rows.filter((row) => row.duration > 0)
    if (clips.length >= 3) {
      const n = clips.length
      const sumX = clips.reduce((sum, row) => sum + row.duration, 0)
      const sumY = clips.reduce((sum, row) => sum + row.seconds, 0)
      const sumXY = clips.reduce((sum, row) => sum + row.duration * row.seconds, 0)
      const sumXX = clips.reduce((sum, row) => sum + row.duration * row.duration, 0)
      const denom = n * sumXX - sumX * sumX
      if (denom !== 0) {
        const slope = (n * sumXY - sumX * sumY) / denom
        const intercept = (sumY - slope * sumX) / n
        return Math.max(5, Math.round(slope * durationSec + intercept))
      }
    }
    return Math.round(16 + 13.7 * durationSec)
  }

  /** Registered-user queue view; others' prompts stay out. */
  snapshot(userId: string): Record<string, unknown> {
    const jobs = this.db.raw
      .prepare("SELECT * FROM gen_jobs WHERE state IN ('queued', 'dispatched', 'running') ORDER BY created_at")
      .all() as unknown as JobRow[]
    const backends = this.backendRows().map((row) => ({
      ...row,
      running: jobs.filter((job) => job.backend_id === row.id && job.state !== 'queued').length,
      queued: jobs.filter((job) => job.backend_id === null && job.kind === row.kind).length,
    }))
    const ahead = new Map<string, number>()
    const view = jobs.map((job, index) => {
      const backend = job.backend_id ?? (job.kind === 'image' ? this.imagePool.list()[0]?.id : this.pool.list()[0]?.id) ?? 'idle'
      const estimate = this.estimateSeconds(backend, job.kind === 'image' ? 0 : job.duration_sec)
      let eta: number
      if (job.state === 'queued') {
        eta = (ahead.get(backend) ?? 0) + estimate
        ahead.set(backend, eta)
      } else {
        eta = Math.max(0, Math.round(estimate * (1 - job.progress / 100)))
        ahead.set(backend, (ahead.get(backend) ?? 0) + eta)
      }
      const order = job.order_id === null ? undefined : (this.db.raw.prepare('SELECT user_id, kind, base_pet_id, summary FROM mint_orders WHERE id = ?').get(job.order_id) as unknown as { user_id: string; kind: string; base_pet_id: string | null; summary: string | null } | undefined)
      const attempt = this.db.raw.prepare('SELECT user_id, plan FROM mint_attempts WHERE id = ?').get(job.attempt_id) as { user_id: string; plan: string } | undefined
      // Background state jobs have no order; the item still says the kind.
      const itemId = attempt ? (JSON.parse(attempt.plan) as AttemptPlan).itemId : undefined
      const orderKind = order?.kind ?? (itemId ? (this.db.raw.prepare('SELECT kind FROM item_definitions WHERE id = ?').get(itemId) as { kind: string } | undefined)?.kind : undefined)
      const owner = order?.user_id ?? attempt?.user_id
      const mine = owner === userId
      const ownerRow = owner === undefined ? undefined : (this.db.raw.prepare('SELECT display_name, username FROM users WHERE id = ?').get(owner) as { display_name: string; username: string } | undefined)
      return {
        id: job.id,
        position: index + 1,
        kind: job.kind,
        orderKind: orderKind ?? null,
        state: job.state,
        progress: job.state === 'queued' ? 0 : job.progress,
        etaSeconds: Math.max(0, eta),
        backend: job.backend_id === null ? null : backends.find((row) => row.id === job.backend_id)?.label ?? null,
        mine,
        user: mine ? '你' : (ownerRow?.display_name || ownerRow?.username || '某位用户'),
        action: job.action_name,
        startedAt: job.started_at === null ? null : new Date(job.started_at).toISOString(),
        ...(mine ? { motion: job.kind === 'image' ? '' : job.motion, durationSec: job.duration_sec, petId: job.pet_id } : {}),
        orderSummary: order?.summary === null || order?.summary === undefined ? null : order.summary.slice(0, 80),
        orderId: job.order_id,
      }
    })
    return { backends, jobs: view }
  }
}
