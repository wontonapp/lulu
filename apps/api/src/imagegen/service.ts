import { randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'

import type { EventKind, EventPayloads } from '@cellar/shared'

import type { Db } from '../db.js'
import type { Paths } from '../paths.js'
import { quotaWindow } from '../quota.js'
import { ToolError } from '../tools.js'
import type { UsageLedger } from '../usage.js'
import {
  IMAGE_DAILY_LIMIT,
  IMAGE_SIZES,
  ImageGenError,
  MAX_IMAGE_COUNT,
  MAX_IMAGE_REFERENCES,
  type ImageGenFailureCategory,
  type ImageGenProvider,
  type ImageGenReference,
  type ImageGenStatus,
  type ImageSize,
} from './provider.js'

const MAX_REFERENCE_BYTES = 8 * 1024 * 1024
const TICK_MS = 500
const EMIT_MS = 800
const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' }

interface Draft {
  imageId: string
  providerId: string
  taskId: string
  userId: string
  roundId: string
  prompt: string
  count: number
  status: ImageGenStatus['state']
  done: number
  position: number | null
  emittedAt: number
}

interface SubmitContext {
  taskId: string
  userId: string
  roundId?: string
  timezone: string
}

export interface ImageGenServiceDeps {
  provider: ImageGenProvider
  db: Pick<Db, 'addBubble' | 'setBubble' | 'addDeliverable' | 'raw'>
  paths: Pick<Paths, 'resolveReal' | 'writeBuffer' | 'deliver'>
  usage: Pick<UsageLedger, 'record' | 'sum'>
  emit: <K extends EventKind>(taskId: string, kind: K, payload: EventPayloads[K]) => Promise<unknown>
  /** A later failure comes after the turn ended; the owner should hear it. */
  wake?: (taskId: string, text: string) => Promise<unknown>
}

/** Turns `image_generate` into a card the web updates in place while the GPU draws. */
export class ImageGenService {
  readonly #deps: ImageGenServiceDeps
  readonly #jobs = new Map<string, Draft>()
  #tick: NodeJS.Timeout | undefined
  #polling = false
  #lock: Promise<unknown> = Promise.resolve()

  constructor(deps: ImageGenServiceDeps) {
    this.#deps = deps
  }

  /** Pending cards from the previous process cannot resume; say so once. */
  recover(): void {
    const rows = this.#deps.db.raw
      .prepare("SELECT id FROM bubbles WHERE type = 'deliverable' AND deliverable_id IS NULL AND text LIKE '正在画｜%'")
      .all() as { id: string }[]
    for (const row of rows) this.#deps.db.setBubble(row.id, { text: '没画完｜服务重启，没画完，再画一次' })
  }

  stop(): void {
    clearInterval(this.#tick)
    this.#tick = undefined
    this.#deps.provider.stop?.()
  }

  submit(ctx: SubmitContext, args: Record<string, unknown>): Promise<unknown> {
    const run = this.#lock.then(() => this.#submit(ctx, args))
    this.#lock = run.catch(() => undefined)
    return run
  }

  async #submit(ctx: SubmitContext, args: Record<string, unknown>): Promise<unknown> {
    const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : ''
    if (prompt === '') throw new ToolError('invalid_input', 'prompt 不能为空')
    if (prompt.length > 1_000) throw new ToolError('invalid_input', 'prompt 太长了，收在 1000 字以内')
    const count = args.count === undefined ? 1 : Math.floor(Number(args.count))
    if (!Number.isFinite(count) || count < 1 || count > MAX_IMAGE_COUNT) throw new ToolError('invalid_input', `张数要在 1-${MAX_IMAGE_COUNT} 之间`)
    const size = (typeof args.size === 'string' && args.size !== '' ? args.size : '1024x1024') as ImageSize
    if (!IMAGE_SIZES.includes(size)) throw new ToolError('invalid_input', `尺寸只能是 ${IMAGE_SIZES.join('、')}`)
    const [width, height] = size.split('x').map(Number) as [number, number]

    const references: ImageGenReference[] = []
    const raw = Array.isArray(args.references) ? args.references : []
    if (raw.length > MAX_IMAGE_REFERENCES) throw new ToolError('invalid_input', `参考图最多 ${MAX_IMAGE_REFERENCES} 张`)
    for (const entry of raw) {
      if (typeof entry !== 'string' || entry.trim() === '') throw new ToolError('invalid_input', '参考图要写文件夹里的路径')
      const file = await this.#deps.paths.resolveReal(ctx.userId, ctx.taskId, entry).catch((error: unknown) => {
        throw new ToolError('invalid_input', `参考图 ${entry} 指向文件夹外面或不存在（${error instanceof Error ? error.message : String(error)}）`)
      })
      const info = await stat(file).catch(() => undefined)
      if (!info?.isFile()) throw new ToolError('invalid_input', `参考图 ${entry} 不存在`)
      if (info.size > MAX_REFERENCE_BYTES) throw new ToolError('invalid_input', `参考图 ${entry} 超过 8 MB`)
      const mime = MIME[path.extname(file).toLowerCase()]
      if (!mime) throw new ToolError('invalid_input', `参考图 ${entry} 要是 png、jpg、webp 或 gif`)
      references.push({ name: path.basename(file), mime, bytes: await readFile(file) })
    }

    const roundId = ctx.roundId ?? ''
    const day = quotaWindow('day', Date.now(), ctx.timezone)
    const used = this.#deps.usage.sum(ctx.userId, 'self', day.start, day.end, 'image').output
    const left = IMAGE_DAILY_LIMIT - used
    if (left < count) {
      throw new ToolError(
        'quota_exceeded',
        left <= 0 ? `今天 ${IMAGE_DAILY_LIMIT} 张已经画完了，明天再来` : `今天还能画 ${left} 张，少画几张或者明天再来`,
      )
    }

    let handle: { id: string; position: number }
    try {
      handle = await this.#deps.provider.submit({ prompt, width, height, count, references })
    } catch (error) {
      if (error instanceof ImageGenError) throw new ToolError(error.category, error.message)
      throw error
    }

    for (let index = 0; index < count; index += 1) {
      this.#deps.usage.record({ userId: ctx.userId, purpose: 'image', source: 'platform', inputTokens: 0, outputTokens: 1, taskId: ctx.taskId })
    }
    const imageId = randomUUID()
    this.#deps.db.addBubble({ id: imageId, roundId, taskId: ctx.taskId, type: 'deliverable', text: `正在画｜${prompt.slice(0, 60)}` })
    const draft: Draft = { imageId, providerId: handle.id, taskId: ctx.taskId, userId: ctx.userId, roundId, prompt, count, status: 'queued', done: 0, position: handle.position, emittedAt: Date.now() }
    this.#jobs.set(imageId, draft)
    await this.#deps.emit(ctx.taskId, 'image.pending', { taskId: ctx.taskId, roundId, imageId, prompt, count })
    await this.#deps.emit(ctx.taskId, 'image.progress', { taskId: ctx.taskId, roundId, imageId, position: handle.position, done: 0, count })
    if (this.#tick === undefined) {
      this.#tick = setInterval(() => void this.#poll(), TICK_MS)
      this.#tick.unref()
    }
    return { imageId, position: handle.position, count, drawing: true }
  }

  async #poll(): Promise<void> {
    if (this.#polling) return
    this.#polling = true
    try {
      for (const job of [...this.#jobs.values()]) {
        const view = this.#deps.provider.status(job.providerId)
        if (!view) {
          await this.#fail(job, 'upstream_error', '生图丢了，再画一次')
          continue
        }
        while (job.done < view.results.length && this.#jobs.has(job.imageId)) {
          const index = job.done
          await this.#land(job, view.results[index]!, index)
          job.done = index + 1
        }
        if (!this.#jobs.has(job.imageId)) continue
        if (view.state === 'failed' || view.error) {
          await this.#fail(job, view.error?.category ?? 'upstream_error', view.error?.message ?? '没画出来')
          continue
        }
        if (view.state === 'done') {
          this.#settle(job)
          continue
        }
        job.status = view.state
        if (view.position !== job.position || Date.now() - job.emittedAt >= EMIT_MS) {
          job.position = view.position
          job.emittedAt = Date.now()
          await this.#deps.emit(job.taskId, 'image.progress', { taskId: job.taskId, roundId: job.roundId, imageId: job.imageId, position: view.position, done: job.done, count: job.count })
        }
      }
    } finally {
      this.#polling = false
    }
  }

  async #land(job: Draft, result: { mime: string; bytes: Buffer }, index: number): Promise<void> {
    const base = job.prompt.replace(/[\\/:*?"<>|\n\r\t]+/g, '-').replace(/\s+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || '图片'
    const name = job.count > 1 ? `${base}-${index + 1}.png` : `${base}.png`
    const relative = `public/images/${job.imageId}-${index + 1}.png`
    try {
      await this.#deps.paths.writeBuffer(job.userId, job.taskId, relative, result.bytes)
      const delivered = await this.#deps.paths.deliver(job.userId, job.taskId, relative, name)
      const deliverableId = randomUUID()
      this.#deps.db.addDeliverable({ id: deliverableId, taskId: job.taskId, path: delivered.path, name, size: delivered.size, mime: result.mime })
      this.#deps.db.setBubble(job.imageId, { text: name, deliverableId })
      await this.#deps.emit(job.taskId, 'image.ready', {
        taskId: job.taskId,
        roundId: job.roundId,
        imageId: job.imageId,
        deliverableId,
        name,
        mime: result.mime,
        size: delivered.size,
        path: delivered.path,
        index,
        count: job.count,
      })
    } catch (error) {
      await this.#fail(job, 'upstream_error', `图画好了但存不下来：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  async #fail(job: Draft, category: ImageGenFailureCategory, message: string): Promise<void> {
    if (!this.#jobs.has(job.imageId)) return
    this.#deps.provider.forget(job.providerId)
    this.#deps.db.setBubble(job.imageId, { text: `没画成｜${message}` })
    await this.#deps.emit(job.taskId, 'image.failed', { taskId: job.taskId, roundId: job.roundId, imageId: job.imageId, message, category })
    this.#settle(job)
    const wake = this.#deps.wake
    if (!wake) return
    await wake(job.taskId, `（系统）刚才那张图没画成：${message}。用一句话告诉用户，需要就再调用 image_generate 重画。`).catch(() => undefined)
  }

  #settle(job: Draft): void {
    this.#jobs.delete(job.imageId)
    if (this.#jobs.size === 0 && this.#tick !== undefined) {
      clearInterval(this.#tick)
      this.#tick = undefined
    }
  }
}
