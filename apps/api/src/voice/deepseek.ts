import { ProxyAgent } from 'undici'

import { VoiceError, type AsrResult, type Transcriber } from './types.js'

interface DeepSeekOptions {
  url: string
  key: string
  timeoutMs: number
  proxy?: string
}

const PRIVATE = /^(localhost$|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$)/

const EXT: Record<string, string> = { 'audio/wav': 'wav', 'audio/ogg': 'ogg' }

function failure(status: number, detail: string): VoiceError {
  if (status === 400 || status === 422) return new VoiceError(400, 'invalid_audio', '上游没认出这段音频')
  if (status === 401 || status === 403) return new VoiceError(502, 'asr_not_open', '语音识别还没开通')
  if (status === 413) return new VoiceError(413, 'audio_too_large', '录音太大，分两段说吧')
  if (status === 408 || status === 504) return new VoiceError(504, 'asr_timeout', '识别太久没回来')
  if (status === 429) return new VoiceError(503, 'asr_busy', '识别服务正忙，稍后再试')
  return new VoiceError(502, 'asr_failed', `识别服务出错${detail === '' ? '' : `：${detail.slice(0, 120)}`}`)
}

/** DeepSeek's one-shot file endpoint; `POST /v1/tools/asr`, field `file`. */
export class DeepSeekTranscriber implements Transcriber {
  readonly #options: DeepSeekOptions
  readonly #dispatcher: ProxyAgent | undefined

  constructor(options: DeepSeekOptions) {
    this.#options = options
    const target = new URL(options.url)
    if (options.proxy && !PRIVATE.test(target.hostname)) this.#dispatcher = new ProxyAgent(options.proxy)
  }

  async transcribe(bytes: Buffer, mediaType: 'audio/wav' | 'audio/ogg', signal: AbortSignal): Promise<AsrResult> {
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(bytes)], { type: mediaType }), `voice.${EXT[mediaType]}`)
    const timer = AbortSignal.timeout(this.#options.timeoutMs)
    let response: Response
    try {
      response = await fetch(this.#options.url, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.#options.key}`, accept: 'application/json' },
        body: form,
        signal: AbortSignal.any([signal, timer]),
        ...(this.#dispatcher ? { dispatcher: this.#dispatcher } : {}),
      } as RequestInit)
    } catch (error) {
      if (timer.aborted) throw new VoiceError(504, 'asr_timeout', '识别太久没回来')
      if ((error as Error).name === 'AbortError') throw new VoiceError(504, 'asr_timeout', '识别太久没回来')
      throw new VoiceError(502, 'asr_failed', `识别服务连不上：${(error as Error).message.slice(0, 120)}`)
    }
    const body = await response.text()
    if (!response.ok) {
      let detail = body
      try {
        const parsed = JSON.parse(body) as { error?: { message?: unknown } }
        if (typeof parsed.error?.message === 'string') detail = parsed.error.message
      } catch {
        // Keep the raw body as the detail.
      }
      throw failure(response.status, detail)
    }
    let parsed: { text?: unknown; duration_ms?: unknown }
    try {
      parsed = JSON.parse(body) as typeof parsed
    } catch {
      throw new VoiceError(502, 'asr_failed', '识别服务回的不是 JSON')
    }
    if (typeof parsed.text !== 'string') throw new VoiceError(502, 'asr_failed', '识别服务没给文字')
    const durationMs = Number(parsed.duration_ms)
    return { text: parsed.text, durationMs: Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0 }
  }
}
