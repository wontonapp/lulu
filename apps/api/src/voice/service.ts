import type { ApiConfig } from '../config.js'
import type { Db } from '../db.js'
import type { ModelService } from '../models/service.js'
import type { UsageLedger } from '../usage.js'
import { inspectAudio, splitWav } from './audio.js'
import { decodeOggToWav, decodeWechatAudio } from './decode.js'
import { DeepSeekTranscriber } from './deepseek.js'
import { glossarySection, parseGlossary, scanGlossary, type GlossaryEntry } from './glossary.js'
import { VoiceLimiter } from './limiter.js'
import { editSelection, polishTranscript, type Scene } from './polish.js'
import { VoiceError, type Transcriber } from './types.js'

export interface VoiceDeps {
  config: ApiConfig
  usage: UsageLedger
  models: ModelService
  db: Db
  transcriber?: Transcriber
}

export interface VoiceResult {
  raw: string
  polished: string
  /** False when the cleanup model failed or its output was refused. */
  polishedOk: boolean
}

export interface VoiceStream {
  /** The transcript after the confident glossary pass; shown first. */
  raw: (text: string) => void
  /** The whole visible polish draft so far. */
  draft: (text: string) => void
  /** A keepalive while long audio is still being recognised. */
  beat?: () => void
}

const MIN_POLISH_CHARS = 4
const MAX_EDIT_TEXT = 2_000
const PIECE_SECONDS = 110

/** Join overlap pieces without repeating the words both sides heard. */
export function joinTranscripts(parts: string[]): string {
  let out = ''
  for (const part of parts) {
    const clean = part.trim()
    if (clean === '') continue
    if (out === '') {
      out = clean
      continue
    }
    const tail = out.replace(/[。，！？,.!?]+$/, '')
    let overlap = Math.min(48, tail.length, clean.length)
    while (overlap > 0 && tail.slice(-overlap) !== clean.slice(0, overlap)) overlap -= 1
    out = overlap > 0 ? `${tail}${clean.slice(overlap)}` : out + clean
  }
  return out
}

export class VoiceService {
  readonly #config: ApiConfig
  readonly #usage: UsageLedger
  readonly #models: ModelService
  readonly #db: Db
  readonly #transcriber: Transcriber
  readonly #limiter: VoiceLimiter
  readonly #liveLimiter: VoiceLimiter
  readonly #liveBusy = new Map<string, number>()

  constructor(deps: VoiceDeps) {
    this.#config = deps.config
    this.#usage = deps.usage
    this.#models = deps.models
    this.#db = deps.db
    this.#transcriber = deps.transcriber ?? new DeepSeekTranscriber({ url: `${deps.config.deepseekBaseUrl}/v1/tools/asr`, key: deps.config.deepseekApiKey, timeoutMs: deps.config.voiceAsrTimeoutMs, proxy: deps.config.deepseekProxy })
    this.#limiter = new VoiceLimiter(deps.config.voicePerHour)
    this.#liveLimiter = new VoiceLimiter(deps.config.voiceLivePerHour)
  }

  get enabled(): boolean {
    return this.#config.deepseekApiKey.trim() !== ''
  }

  capability(): { enabled: boolean; maxSeconds: number; live: { chunkMs: number; overlapMs: number } | null } {
    return { enabled: this.enabled, maxSeconds: this.#config.voiceMaxSeconds, live: this.enabled ? { chunkMs: 1_700, overlapMs: 300 } : null }
  }

  #allow(userId: string): void {
    if (!this.enabled) throw new VoiceError(404, 'voice_disabled', '语音输入还没开通')
    if (this.#limiter.take(userId) === null) {
      throw new VoiceError(429, 'voice_rate_limited', `一小时最多 ${this.#config.voicePerHour} 次，歇一会儿再试`)
    }
  }

  /** One short-lived ASR call while the person is still talking. */
  async live(userId: string, bytes: Buffer, signal: AbortSignal): Promise<string> {
    if (!this.enabled) throw new VoiceError(404, 'voice_disabled', '语音输入还没开通')
    const busy = this.#liveBusy.get(userId) ?? 0
    if (busy >= this.#config.voiceLiveConcurrent) throw new VoiceError(429, 'voice_live_busy', '灰字还在追，稍等')
    if (this.#liveLimiter.take(userId) === null) throw new VoiceError(429, 'voice_live_limited', '这一小时说得有点多了')
    const audio = inspectAudio(bytes, 10)
    this.#liveBusy.set(userId, busy + 1)
    try {
      try {
        const result = await this.#transcriber.transcribe(bytes, `audio/${audio.format}`, signal)
        this.#recordAudio(userId, result.durationMs || audio.durationMs)
        return result.text
      } catch (error) {
        this.#recordAudio(userId, audio.durationMs)
        throw error
      }
    } finally {
      const left = (this.#liveBusy.get(userId) ?? 1) - 1
      if (left <= 0) this.#liveBusy.delete(userId)
      else this.#liveBusy.set(userId, left)
    }
  }

  #entries(userId: string): GlossaryEntry[] {
    return parseGlossary(this.#db.user(userId)?.voice_glossary ?? '')
  }

  #recordTokens(userId: string, usage: { inputTokens: number; outputTokens: number; cachedInputTokens?: number }): void {
    this.#usage.record({
      userId,
      purpose: 'voice',
      source: 'platform',
      inputTokens: usage.inputTokens,
      cachedInputTokens: usage.cachedInputTokens ?? 0,
      outputTokens: usage.outputTokens,
      billed: false,
    })
  }

  #recordAudio(userId: string, durationMs: number): void {
    this.#usage.record({
      userId,
      purpose: 'voice',
      source: 'platform',
      inputTokens: 0,
      outputTokens: 0,
      audioSeconds: Math.max(1, Math.ceil(durationMs / 1_000)),
      billed: false,
    })
  }

  /** Validate, decode Ogg if needed, and split anything over DeepSeek's 120 seconds. */
  async #hear(userId: string, bytes: Buffer, signal: AbortSignal, onPiece?: () => void): Promise<string> {
    const audio = inspectAudio(bytes, this.#config.voiceMaxSeconds)
    let source = bytes
    let format = audio.format
    try {
      if (audio.durationMs > 120_000) {
        if (format === 'ogg') {
          const decoded = await decodeOggToWav(source, {
            ffmpegPath: this.#config.ffmpegPath,
            silkDecoderPath: this.#config.silkDecoderPath,
            maxSeconds: this.#config.voiceMaxSeconds,
          })
          source = decoded.bytes
          format = 'wav'
        }
        const texts: string[] = []
        let heard = 0
        for (const piece of splitWav(source, PIECE_SECONDS)) {
          const result = await this.#transcriber.transcribe(piece, 'audio/wav', signal)
          heard += result.durationMs
          texts.push(result.text)
          onPiece?.()
        }
        this.#recordAudio(userId, heard || audio.durationMs)
        return joinTranscripts(texts)
      }
      const result = await this.#transcriber.transcribe(source, `audio/${format}`, signal)
      this.#recordAudio(userId, result.durationMs || audio.durationMs)
      return result.text
    } catch (error) {
      this.#recordAudio(userId, audio.durationMs)
      throw error
    }
  }

  async #polish(userId: string, raw: string, scene: Scene, signal: AbortSignal, hooks?: VoiceStream): Promise<VoiceResult> {
    const entries = this.#entries(userId)
    const scanned = scanGlossary(raw.trim(), entries)
    const text = scanned.text
    hooks?.raw(text)
    if ([...text].length < MIN_POLISH_CHARS) return { raw: text, polished: text, polishedOk: false }
    const glossary = glossarySection(entries, scanned.candidates)
    const result = await polishTranscript({
      config: this.#config,
      models: this.#models,
      userId,
      text,
      scene,
      entries,
      ...(glossary ? { glossary } : {}),
      ...(hooks ? { onText: hooks.draft } : {}),
      signal,
    })
    if (result.usage.inputTokens > 0 || result.usage.outputTokens > 0) this.#recordTokens(userId, result.usage)
    return { raw: text, polished: result.text, polishedOk: result.ok }
  }

  /** A browser upload: already WAV or Ogg, validated before it leaves the box. */
  async transcribe(userId: string, bytes: Buffer, scene: Scene, signal: AbortSignal, hooks?: VoiceStream): Promise<VoiceResult> {
    this.#allow(userId)
    const text = await this.#hear(userId, bytes, signal, () => hooks?.beat?.())
    return this.#polish(userId, text, scene, signal, hooks)
  }

  /** WeChat: an AMR/SILK clip first becomes WAV, then the same route. */
  async transcribeWechat(userId: string, bytes: Buffer, signal: AbortSignal): Promise<VoiceResult> {
    this.#allow(userId)
    const decoded = await decodeWechatAudio(bytes, {
      ffmpegPath: this.#config.ffmpegPath,
      silkDecoderPath: this.#config.silkDecoderPath,
      maxSeconds: this.#config.voiceMaxSeconds,
    })
    const text = await this.#hear(userId, decoded.bytes, signal)
    return this.#polish(userId, text, 'wechat', signal)
  }

  /** WeChat already sent us a transcript; only cleanup is left. */
  async polishText(userId: string, text: string, signal: AbortSignal): Promise<string> {
    this.#allow(userId)
    return (await this.#polish(userId, text, 'wechat', signal)).polished
  }

  /**
   * Spoken edit of a selection. The instruction must be heard before the
   * caller replaces anything; a question or a model stumble is "unchanged".
   */
  async edit(userId: string, bytes: Buffer, input: { selected: string; scene: Scene }, signal: AbortSignal): Promise<{ action: 'replace' | 'unchanged'; text: string }> {
    this.#allow(userId)
    const selected = input.selected.trim().slice(0, MAX_EDIT_TEXT)
    if ([...selected].length < 2) throw new VoiceError(400, 'edit_too_short', '选中的字太少了')
    const instruction = (await this.#hear(userId, bytes, signal)).trim()
    if (instruction === '') throw new VoiceError(422, 'edit_heard_nothing', '没听清要改什么，原文没动')
    const entries = this.#entries(userId)
    const scanned = scanGlossary(instruction, entries)
    const glossary = glossarySection(entries, scanned.candidates)
    const result = await editSelection({
      config: this.#config,
      models: this.#models,
      userId,
      instruction: scanned.text,
      selected,
      scene: input.scene,
      entries,
      ...(glossary ? { glossary } : {}),
      signal,
    })
    if (result.usage.inputTokens > 0 || result.usage.outputTokens > 0) this.#recordTokens(userId, result.usage)
    if (result.error) throw new VoiceError(502, 'edit_failed', '模型没改成，原文没动')
    if (result.action === 'unchanged') return { action: 'unchanged', text: selected }
    return { action: 'replace', text: result.text }
  }
}
