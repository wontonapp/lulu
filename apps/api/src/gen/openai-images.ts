import { readSecretFile, type ImageBackendConfig } from '../config.js'
import type { ImageBackend, ImageOptions, ImageResult } from './image.js'
import { BackendError, GpuBusyError, TransportError, type HealthProbe } from './types.js'

const HEALTH_TIMEOUT_MS = 4_000
/** The GPU service itself gives up after 180 s; leave it room to answer. */
const CALL_TIMEOUT_MS = 200_000
const BUSY: Record<string, true> = {
  gpu_busy_video: true,
  gpu_busy: true,
  busy: true,
  video_queue_unknown: true,
  gpu_state_unknown: true,
  gpu_out_of_memory: true,
}

function retryAfter(response: Response, fallbackMs: number): number {
  const raw = Number(response.headers.get('retry-after'))
  const seconds = Number.isFinite(raw) && raw > 0 ? raw : fallbackMs / 1000
  return Math.min(Math.max(Math.round(seconds), 1), 300) * 1_000
}

/**
 * An OpenAI Images-compatible endpoint (`/v1/images/edits`, `/v1/images/generations`).
 * Only standard fields are sent; vendor knobs travel through the configured
 * `extra` map, so the next compatible vendor is one config entry.
 */
export class OpenAIImagesBackend implements ImageBackend {
  readonly id: string
  readonly label: string
  readonly maxConcurrent: number
  readonly device: string
  readonly capabilities = { maxWidth: 1024, maxHeight: 1024, supportsEdit: true }
  readonly #base: string
  readonly #apiKey?: string
  readonly #model?: string
  readonly #extra: Record<string, string | number>
  readonly #health: string
  readonly #size?: string

  constructor(config: ImageBackendConfig) {
    this.id = config.id
    this.label = config.label
    this.maxConcurrent = config.maxConcurrent
    this.device = config.device
    this.#base = config.baseUrl.replace(/\/$/, '')
    this.#apiKey = config.apiKey ?? readSecretFile(config.apiKeyFile)
    if (!this.#apiKey && config.apiKeyFile) throw new Error(`image backend ${config.id}: apiKeyFile 读不到（${config.apiKeyFile}）`)
    this.#model = config.model
    this.#extra = config.extra ?? {}
    this.#health = config.healthUrl ?? `${this.#base}/health`
    this.#size = config.size
  }

  #headers(json: boolean): Record<string, string> {
    return {
      ...(json ? { 'content-type': 'application/json' } : {}),
      ...(this.#apiKey ? { authorization: `Bearer ${this.#apiKey}` } : {}),
    }
  }

  async #fail(response: Response): Promise<never> {
    const text = (await response.text()).slice(0, 400)
    let code = ''
    try {
      const body = JSON.parse(text) as { error?: { code?: unknown } }
      code = typeof body.error?.code === 'string' ? body.error.code : ''
    } catch {
      // Not the documented JSON shape; the status still decides.
    }
    const detail = `${this.id}: ${response.status}${code ? ` ${code}` : ''} ${text}`
    if (response.status === 429) throw new GpuBusyError(detail, retryAfter(response, 20_000))
    // The gateway could not reach or finish with the vendor.
    if (response.status === 502 || response.status === 504) throw new TransportError(detail)
    if (response.status === 401 || response.status === 403) throw new BackendError(`网关鉴权/配置：${detail}`)
    if (response.status === 503) {
      // Unknown codes are transport-shaped so a stuck job still runs out.
      if (BUSY[code] === true) throw new GpuBusyError(detail, retryAfter(response, 30_000))
      throw new TransportError(detail)
    }
    throw new BackendError(detail)
  }

  async probe(): Promise<HealthProbe> {
    try {
      const response = await fetch(this.#health, { redirect: 'error', signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) })
      if (!response.ok) return { ok: false, reason: `健康检查返回 HTTP ${response.status}` }
      const body = (await response.json()) as { comfyui?: unknown }
      return body.comfyui === 'down' ? { ok: false, reason: 'ComfyUI 没起来' } : { ok: true }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false, reason: /timeout|timed out/i.test(message) ? '健康检查 4 秒没回应' : message }
    }
  }

  async health(): Promise<boolean> {
    return (await this.probe()).ok
  }

  async #call(path: string, init: RequestInit, timeout = CALL_TIMEOUT_MS): Promise<ImageResult> {
    let response: Response
    try {
      response = await fetch(`${this.#base}${path}`, { redirect: 'error', ...init, signal: AbortSignal.timeout(timeout) })
    } catch (error) {
      throw new TransportError(`${this.id}: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (!response.ok) await this.#fail(response)
    let body: { data?: { b64_json?: unknown }[]; seed?: unknown }
    try {
      body = (await response.json()) as typeof body
    } catch {
      throw new BackendError(`${this.id}: 响应不是 JSON`)
    }
    const encoded = body.data?.[0]?.b64_json
    if (typeof encoded !== 'string' || encoded === '') throw new BackendError(`${this.id}: 响应里没有图`)
    return {
      name: 'image.png',
      mime: 'image/png',
      bytes: Buffer.from(encoded, 'base64'),
      ...(typeof body.seed === 'number' || typeof body.seed === 'string' ? { seed: String(body.seed) } : {}),
    }
  }

  #fields(prompt: string, options: ImageOptions | undefined): [string, string | number][] {
    const fields: [string, string | number][] = [
      ['prompt', prompt],
      ['size', this.#size ?? `${options?.width ?? 1024}x${options?.height ?? 1024}`],
      ['n', 1],
      ['response_format', 'b64_json'],
    ]
    if (this.#model) fields.push(['model', this.#model])
    for (const [key, value] of Object.entries(this.#extra)) fields.push([key, String(value)])
    if (options?.seed !== undefined) fields.push(['seed', options.seed])
    return fields
  }

  async generate(prompt: string, options?: ImageOptions): Promise<ImageResult> {
    const json = Object.fromEntries(this.#fields(prompt, options))
    return this.#call('/v1/images/generations', { method: 'POST', headers: this.#headers(true), body: JSON.stringify(json) })
  }

  async edit(images: ImageResult[], prompt: string, options?: ImageOptions): Promise<ImageResult> {
    const form = new FormData()
    for (const [key, value] of this.#fields(prompt, options)) form.append(key, String(value))
    for (const image of images) form.append('image[]', new Blob([new Uint8Array(image.bytes)], { type: image.mime }), image.name)
    return this.#call('/v1/images/edits', { method: 'POST', headers: this.#headers(false), body: form })
  }
}
