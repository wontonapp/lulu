import { api, apiFetch, ApiError } from './api'
import { createSseParser } from './sse'

export interface VoiceCapability {
  enabled: boolean
  maxSeconds: number
  live: { chunkMs: number; overlapMs: number } | null
}

export type Scene = 'main_chat' | 'group_chat' | 'dm' | 'side_chat' | 'wechat'

export interface VoiceFrame {
  event: 'raw' | 'delta' | 'done' | 'error'
  text: string
  raw?: string
  polished?: string
  polishedOk?: boolean
  code?: string
  status?: number
  message?: string
}

/** Above the server's default ASR timeout; a slow clip must not look dead. */
export const STREAM_IDLE_MS = 35_000

let pending: Promise<VoiceCapability> | null = null

/** The server decides whether the microphone exists; one lookup per page load. */
export function loadVoiceCapability(): Promise<VoiceCapability> {
  pending ??= api<{ voice?: Partial<VoiceCapability> }>('/api/config')
    .then((body) => ({
      enabled: body.voice?.enabled === true,
      maxSeconds: body.voice?.maxSeconds ?? 240,
      live: body.voice?.live?.chunkMs ? { chunkMs: body.voice.live.chunkMs, overlapMs: body.voice.live.overlapMs ?? 0 } : null,
    }))
    .catch(() => {
      pending = null
      return { enabled: false, maxSeconds: 240, live: null }
    })
  return pending
}

export function liveVoice(form: FormData, signal: AbortSignal): Promise<{ text: string }> {
  return api<{ text: string }>('/api/voice/live', { method: 'POST', form, signal, timeoutMs: 30_000 })
}

export function resetVoiceCapability(): void {
  pending = null
}

/** Multipart upload whose body is an SSE stream of raw, deltas and the final guard result. */
export async function streamVoice(form: FormData, signal: AbortSignal, onFrame: (frame: VoiceFrame) => void, idleMs = STREAM_IDLE_MS): Promise<void> {
  const response = await apiFetch('/api/voice/transcribe', {
    method: 'POST',
    form,
    signal,
    timeoutMs: 90_000,
    headers: { accept: 'text/event-stream' },
  })
  if (!response.body) throw new Error('stream missing')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const parser = createSseParser((frame) => {
    if (!frame.event || !['raw', 'delta', 'done', 'error'].includes(frame.event)) return
    let data: Partial<VoiceFrame> = {}
    try {
      data = JSON.parse(frame.data) as Partial<VoiceFrame>
    } catch {
      return
    }
    onFrame({ ...data, event: frame.event as VoiceFrame['event'], text: data.text ?? '' })
  })
  for (;;) {
    let timerId: ReturnType<typeof setTimeout> | undefined
    const idle = new Promise<never>((_, reject) => {
      timerId = setTimeout(() => reject(new ApiError('timeout', 0, `no data in ${idleMs}ms`)), idleMs)
    })
    let read
    try {
      read = await Promise.race([reader.read(), idle])
    } catch (error) {
      void reader.cancel().catch(() => undefined)
      if (signal.aborted) throw error
      if (error instanceof ApiError) throw error
      throw new ApiError('timeout', 0, (error as Error).message)
    } finally {
      clearTimeout(timerId)
    }
    if (read.done) break
    parser.push(decoder.decode(read.value, { stream: true }))
  }
  parser.flush()
}

export interface EditOutcome {
  action: 'replace' | 'unchanged'
  text: string
}

export function editSelection(form: FormData, signal: AbortSignal): Promise<EditOutcome> {
  return api<EditOutcome>('/api/voice/edit', { method: 'POST', form, signal, timeoutMs: 90_000 })
}
