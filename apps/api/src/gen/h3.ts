import { execFile } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'

import type { GenCapabilities, HealthProbe, PollResult, RemoteState, SubmitResult, VideoJob } from './types.js'
import { BackendError, TransportError } from './types.js'

const run = promisify(execFile)
const FFMPEG = 'ffmpeg'
const HEALTH_TIMEOUT_MS = 4_000
const CALL_TIMEOUT_MS = 30_000

function transportStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504
}

/**
 * MiniMax H3 Studio's HTTP API. `reference_images` exists but the product uses
 * the same portrait as the first and the last keyframe so the clip loops.
 */
export class H3Backend {
  readonly id: string
  readonly label: string
  readonly maxConcurrent: number
  readonly device: string
  readonly capabilities: GenCapabilities
  #edge: number
  readonly #base: string

  constructor(input: { id: string; label: string; url: string; maxConcurrent: number; device: string; edge?: number }) {
    this.id = input.id
    this.label = input.label
    this.maxConcurrent = input.maxConcurrent
    this.device = input.device
    this.#edge = input.edge ?? 768
    this.capabilities = { maxDurationSec: 10, width: this.#edge, height: this.#edge, fps: 24, minFrames: 72 }
    this.#base = input.url.replace(/\/$/, '')
  }

  /** The model's official 1:1 input is 768; scale here, not in the node. */
  async #scaled(frame: Buffer): Promise<Buffer> {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'h3-in-'))
    const source = path.join(dir, 'in.png')
    const dest = path.join(dir, 'out.png')
    try {
      await writeFile(source, frame, { mode: 0o600 })
      await run(FFMPEG, ['-y', '-i', source, '-vf', `scale=${this.#edge}:${this.#edge}:flags=lanczos`, '-frames:v', '1', dest])
      return await readFile(dest)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }

  async #call(url: string, init: RequestInit = {}, timeout = CALL_TIMEOUT_MS): Promise<Response> {
    try {
      return await fetch(url, { redirect: 'error', ...init, signal: AbortSignal.timeout(timeout) })
    } catch (error) {
      throw new TransportError(`${this.id}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  async probe(): Promise<HealthProbe> {
    try {
      const response = await this.#call(`${this.#base}/api/health`, {}, HEALTH_TIMEOUT_MS)
      if (!response.ok) return { ok: false, reason: `健康检查返回 HTTP ${response.status}` }
      const body = (await response.json()) as { engine_up?: unknown; comfy_state?: unknown }
      // A busy engine is still reachable; only an absent/down one is offline.
      if (body.comfy_state === 'down') return { ok: false, reason: 'ComfyUI 没起来' }
      if (body.engine_up !== true) return { ok: false, reason: '引擎没起来' }
      return { ok: true }
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error)
      const message = raw.replace(`${this.id}: `, '')
      return { ok: false, reason: /timeout|timed out/i.test(message) ? '健康检查 4 秒没回应' : message }
    }
  }

  async health(): Promise<boolean> {
    return (await this.probe()).ok
  }

  async foreignQueue(): Promise<string[]> {
    const response = await this.#call(`${this.#base}/api/queue`)
    if (!response.ok) throw new TransportError(`${this.id}: queue ${response.status}`)
    const body = (await response.json()) as { running?: { id?: unknown }[]; queued?: { id?: unknown }[] }
    return [...(body.running ?? []), ...(body.queued ?? [])]
      .map((job) => job.id)
      .filter((id): id is string => typeof id === 'string')
  }

  async submit(job: VideoJob): Promise<SubmitResult> {
    const handle = await open(job.portrait, 'r')
    let raw: Buffer
    try {
      raw = await handle.readFile()
    } finally {
      await handle.close()
    }
    const frame = await this.#scaled(raw)
    const form = new FormData()
    form.append('prompt', job.prompt)
    form.append('height', String(this.capabilities.height))
    form.append('width', String(this.capabilities.width))
    form.append('duration', String(job.durationSec))
    form.append('num_frames', String(Math.max(this.capabilities.minFrames, Math.round(job.durationSec * this.capabilities.fps))))
    form.append('num_inference_steps', '4')
    form.append('seed', job.seed)
    form.append('keyframe_first', new Blob([new Uint8Array(frame)], { type: 'image/png' }), 'frame.png')
    form.append('keyframe_last', new Blob([new Uint8Array(frame)], { type: 'image/png' }), 'frame.png')
    const response = await this.#call(`${this.#base}/api/generate_with_refs`, { method: 'POST', body: form })
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 400)
      if (transportStatus(response.status)) throw new TransportError(`${this.id}: ${response.status} ${detail}`)
      throw new BackendError(`${this.id}: ${response.status} ${detail}`)
    }
    const body = (await response.json()) as { id?: unknown }
    if (typeof body.id !== 'string' || body.id === '') throw new BackendError(`${this.id}: 提交后没有作业号`)
    return { remoteId: body.id }
  }

  async poll(remoteId: string): Promise<PollResult> {
    const response = await this.#call(`${this.#base}/api/jobs/${encodeURIComponent(remoteId)}`)
    if (response.status === 404) throw new BackendError(`${this.id}: 作业不存在`)
    if (!response.ok) {
      if (transportStatus(response.status)) throw new TransportError(`${this.id}: ${response.status}`)
      throw new BackendError(`${this.id}: ${response.status}`)
    }
    const body = (await response.json()) as {
      status?: unknown
      progress?: unknown
      eta_seconds?: unknown
      video_url?: unknown
      error?: unknown
    }
    const map: Record<string, RemoteState> = { queued: 'queued', pending: 'queued', running: 'running', done: 'done', failed: 'failed', error: 'failed' }
    const state = map[String(body.status)]
    if (!state) throw new BackendError(`${this.id}: 不认识的状态 ${String(body.status)}`)
    return {
      state,
      progress: typeof body.progress === 'number' ? Math.max(0, Math.min(100, Math.round(body.progress))) : 0,
      etaSeconds: typeof body.eta_seconds === 'number' ? Math.max(0, Math.round(body.eta_seconds)) : null,
      ...(typeof body.video_url === 'string' ? { videoUrl: body.video_url } : {}),
      ...(typeof body.error === 'string' ? { error: body.error } : {}),
    }
  }

  async fetch(remoteId: string, videoUrl: string | undefined, dest: string): Promise<void> {
    const origin = new URL(this.#base).origin
    const url = videoUrl ? new URL(videoUrl, `${this.#base}/`) : new URL(`${this.#base}/outputs/${encodeURIComponent(remoteId)}.mp4`)
    // A foreign video_url would make the server fetch an arbitrary host.
    if (url.origin !== origin) throw new BackendError(`${this.id}: 片子在别的站 ${url.origin}`)
    const response = await this.#call(url.toString(), {}, 120_000)
    if (response.status === 404) throw new BackendError(`${this.id}: 片子不在了`)
    if (!response.ok || !response.body) {
      const detail = `${this.id}: 取片 ${response.status}`
      if (transportStatus(response.status)) throw new TransportError(detail)
      throw new BackendError(detail)
    }
    const tmp = path.join(path.dirname(dest), `.${path.basename(dest)}.part`)
    try {
      await pipeline(Readable.fromWeb(response.body as WebReadableStream), createWriteStream(tmp, { mode: 0o600 }))
    } catch (error) {
      await rm(tmp, { force: true })
      throw new TransportError(`${this.id}: 取片中断 ${error instanceof Error ? error.message : String(error)}`)
    }
    await rename(tmp, dest)
  }
}
