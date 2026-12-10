import { useCallback, useEffect, useRef, useState } from 'react'

import { ApiError, isApiError } from '@/lib/api'
import { trimSilence, SPEECH_MIN_MS } from '@/lib/audio-trim'
import { editSelection, liveVoice, loadVoiceCapability, streamVoice, type Scene, type VoiceFrame } from '@/lib/voice'
import { resampleTo16k, VOICE_RATE, wavBlob } from '@/lib/wav'

export type DictationPhase = 'idle' | 'starting' | 'recording' | 'transcribing' | 'error'
export type DictationMode = 'insert' | 'edit'

export interface DictationTarget {
  scene: () => Scene
  text: () => string
  /** The input itself, for focus checks. */
  element: () => HTMLElement | null
  /** Current range in the box, or null when the box is not focused. */
  selection: () => { start: number; end: number } | null
  setText: (text: string) => void
  replace: (start: number, end: number, text: string) => void
  select: (start: number, end: number) => void
  focus: () => void
}

export interface DictationError {
  message: string
  detail: string
  /** A hint that goes by itself, or a failure that stays until the next action. */
  kind: 'notice' | 'fault'
}

interface EditRange {
  start: number
  end: number
  selected: string
  /** The whole box when recording started; a later edit would shift the offsets. */
  snapshot: string
}

interface InsertPoint {
  start: number
  /** The whole box when recording started. */
  snapshot: string
  /** What has been written into the gap so far. */
  applied: string
  /** What the last write put in the box. */
  written: string
  /** Values not yet seen by the input; a batch of frames may render at once. */
  pending: string[]
  frozen: boolean
}

interface UndoPoint extends EditRange {
  /** What the box held right after the replacement. */
  after: string
}

interface FailedTake {
  blob: Blob
  mode: DictationMode
  range: EditRange | null
  scene: Scene
}

const WORKLET = `class VoicePcm extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (channel) this.port.postMessage(channel.slice())
    return true
  }
}
registerProcessor('voice-pcm', VoicePcm)`

/** Worklet when the browser has one, ScriptProcessor otherwise; both push Float32 frames. */
function captureNode(context: AudioContext, chunks: Float32Array[]): Promise<AudioNode> {
  const { promise, resolve } = Promise.withResolvers<AudioNode>()
  const fallback = (): void => {
    const processor = context.createScriptProcessor(4096, 1, 1)
    processor.onaudioprocess = (event) => chunks.push(new Float32Array(event.inputBuffer.getChannelData(0)))
    resolve(processor)
  }
  if (!context.audioWorklet) {
    fallback()
    return promise
  }
  const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }))
  context.audioWorklet.addModule(url)
    .then(() => {
      const worklet = new AudioWorkletNode(context, 'voice-pcm')
      worklet.port.onmessage = (event: MessageEvent<Float32Array>) => chunks.push(event.data)
      resolve(worklet)
    })
    .catch(fallback)
    .finally(() => URL.revokeObjectURL(url))
  return promise
}

function messageOf(error: unknown): DictationError {
  if (isApiError(error, 'voice_rate_limited')) return { message: '这一小时说得有点多了，歇一会儿再试。', detail: error.code, kind: 'fault' }
  if (isApiError(error, 'asr_timeout') || isApiError(error, 'timeout')) return { message: '识别太久没回来，再试一次。', detail: error.code, kind: 'fault' }
  if (isApiError(error, 'asr_not_open') || isApiError(error, 'voice_disabled')) return { message: '语音识别还没开通。', detail: error.code, kind: 'fault' }
  if (isApiError(error, 'invalid_audio') || isApiError(error, 'audio_too_long') || isApiError(error, 'audio_too_large')) {
    return { message: '这段录音没听清，重录一次。', detail: error.code, kind: 'fault' }
  }
  if (isApiError(error)) return { message: '没识别成功，再试一次。', detail: `${error.code}: ${error.message}`, kind: 'fault' }
  return { message: '没识别成功，再试一次。', detail: (error as Error).message, kind: 'fault' }
}

function editMessageOf(error: unknown): DictationError {
  if (isApiError(error, 'edit_heard_nothing')) return { message: '没听清要改什么，原文没动。', detail: error.code, kind: 'notice' }
  if (isApiError(error, 'edit_too_short')) return { message: '先选中至少两个字再改。', detail: error.code, kind: 'notice' }
  if (isApiError(error, 'edit_failed')) return { message: '模型没改成，原文没动。', detail: error.code, kind: 'fault' }
  const base = messageOf(error)
  return { message: base.message.replace('没识别成功', '没听清修改要求') + '原文没动。', detail: base.detail, kind: 'fault' }
}

/** Only an answer that may work on a second try gets the retry button. */
function transient(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false
  if (['network', 'timeout', 'asr_timeout', 'asr_busy', 'asr_failed', 'api_down', 'edit_failed'].includes(error.code)) return true
  if (['invalid_audio', 'audio_too_long', 'audio_too_large', 'edit_too_short', 'edit_heard_nothing', 'voice_disabled', 'voice_rate_limited', 'asr_not_open'].includes(error.code)) return false
  return error.status >= 500
}

function longEnough(text: string): boolean {
  return [...text.trim()].length >= 2
}

function frameError(frame: VoiceFrame): ApiError {
  return new ApiError(frame.code ?? 'asr_failed', frame.status ?? 502, frame.message ?? '识别失败')
}

function mergeChunks(chunks: Float32Array[]): Float32Array {
  let frames = 0
  for (const chunk of chunks) frames += chunk.length
  const merged = new Float32Array(frames)
  let at = 0
  for (const chunk of chunks) {
    merged.set(chunk, at)
    at += chunk.length
  }
  return merged
}

/** Cut raw sample frames from a set of chunks without merging all history. */
export function sliceChunks(chunks: Float32Array[], from: number, to: number): Float32Array {
  const out = new Float32Array(Math.max(0, to - from))
  let at = 0
  for (const chunk of chunks) {
    const start = at
    const end = at + chunk.length
    at = end
    if (end <= from || start >= to) continue
    out.set(chunk.subarray(Math.max(0, from - start), Math.min(chunk.length, to - start)), Math.max(0, start - from))
  }
  return out
}

/** Append only the part the previous text does not already end with. */
export function appendHeard(current: string, heard: string): string {
  if (heard === '') return current
  const tail = current.replace(/[。，！？,.!?]+$/, '')
  let overlap = Math.min(20, tail.length, heard.length)
  while (overlap > 0 && tail.slice(-overlap) !== heard.slice(0, overlap)) overlap -= 1
  return overlap > 0 ? `${tail}${heard.slice(overlap)}` : current + heard
}

function keepAwake(save: (lock: WakeLockSentinel) => void): void {
  if ('wakeLock' in navigator) void navigator.wakeLock.request('screen').then(save).catch(() => undefined)
}

function duration(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

/** Records 16 kHz mono WAV for insertion or for rewriting the current selection. */
export function useDictation(target: DictationTarget, options?: { idleMs?: number; resetKey?: string; noticeMs?: number }) {
  const [enabled, setEnabled] = useState(false)
  const [maxSeconds, setMaxSeconds] = useState(240)
  const [phase, setPhaseState] = useState<DictationPhase>('idle')
  const [mode, setMode] = useState<DictationMode>('insert')
  const [seconds, setSeconds] = useState(0)
  const [level, setLevel] = useState(0)
  const [error, setError] = useState<DictationError | null>(null)
  const [selectionChars, setSelectionChars] = useState(0)
  const [edited, setEdited] = useState(false)
  const [retryable, setRetryable] = useState(false)
  const [liveText, setLiveText] = useState('')
  const [liveError, setLiveError] = useState(false)
  const phaseRef = useRef<DictationPhase>('idle')

  // Page-level marker so the update watcher never reloads over a recording.
  // Set with the phase itself, not a later effect, so callers see it at once.
  useEffect(() => () => {
    delete document.documentElement.dataset.dictating
    window.dispatchEvent(new Event('atelier:dictation'))
  }, [])
  const modeRef = useRef<DictationMode>('insert')
  const targetRef = useRef(target)
  targetRef.current = target
  const maxRef = useRef(maxSeconds)
  maxRef.current = maxSeconds
  const streamRef = useRef<MediaStream | null>(null)
  const contextRef = useRef<AudioContext | null>(null)
  const nodesRef = useRef<AudioNode[]>([])
  const chunksRef = useRef<Float32Array[]>([])
  const rateRef = useRef(VOICE_RATE)
  const wakeRef = useRef<WakeLockSentinel | null>(null)
  const uploadRef = useRef<AbortController | null>(null)
  const startedAtRef = useRef(0)
  const timerRef = useRef<number | undefined>(undefined)
  const frameRef = useRef<number | undefined>(undefined)
  const detachRef = useRef<() => void>(() => undefined)
  const mountedRef = useRef(true)
  const cacheRef = useRef<EditRange | null>(null)
  const rangeRef = useRef<EditRange | null>(null)
  const insertRef = useRef<InsertPoint | null>(null)
  const failedRef = useRef<FailedTake | null>(null)
  const undoRef = useRef<UndoPoint | null>(null)
  const optionsRef = useRef(options)
  optionsRef.current = options
  const liveRef = useRef<{ chunkMs: number; overlapMs: number } | null>(null)
  const liveTimerRef = useRef<number | undefined>(undefined)
  const liveBusyRef = useRef(false)
  const liveFrozenRef = useRef(false)
  const liveSentRef = useRef(0)
  const liveTextRef = useRef('')
  const liveAbortRef = useRef<AbortController | null>(null)

  const setPhase = (next: DictationPhase): void => {
    phaseRef.current = next
    const root = document.documentElement
    if (next === 'starting' || next === 'recording' || next === 'transcribing') root.dataset.dictating = next
    else delete root.dataset.dictating
    window.dispatchEvent(new Event('atelier:dictation'))
    setPhaseState(next)
  }

  useEffect(() => {
    let alive = true
    void loadVoiceCapability().then((capability) => {
      if (!alive) return
      setEnabled(capability.enabled)
      setMaxSeconds(capability.maxSeconds)
      liveRef.current = capability.live
    })
    return () => {
      alive = false
    }
  }, [])

  const dropSelection = useCallback((): void => {
    cacheRef.current = null
    setSelectionChars(0)
  }, [])

  const validSelection = useCallback((): EditRange | null => {
    const cached = cacheRef.current
    const full = targetRef.current.text()
    if (!cached || cached.snapshot !== full) return null
    const selected = full.slice(cached.start, cached.end)
    if (!longEnough(selected)) return null
    return { ...cached, selected }
  }, [])

  useEffect(() => {
    const update = (): void => {
      if (phaseRef.current !== 'idle' && phaseRef.current !== 'error') return
      const live = targetRef.current.selection()
      if (live === null) return
      const full = targetRef.current.text()
      if (live.end - live.start < 2 || !longEnough(full.slice(live.start, live.end))) {
        dropSelection()
        return
      }
      if (document.activeElement !== targetRef.current.element() && cacheRef.current === null) return
      const previous = cacheRef.current
      cacheRef.current = {
        ...(previous && previous.start === live.start && previous.end === live.end ? previous : {}),
        start: live.start,
        end: live.end,
        selected: full.slice(live.start, live.end),
        snapshot: full,
      }
      setSelectionChars(live.end - live.start)
    }
    const leave = (event: FocusEvent): void => {
      if (event.target !== targetRef.current.element()) return
      const next = event.relatedTarget as HTMLElement | null
      if (next?.closest('[data-track="chat.voice"]')) return
      dropSelection()
    }
    document.addEventListener('selectionchange', update)
    document.addEventListener('focusout', leave)
    return () => {
      document.removeEventListener('selectionchange', update)
      document.removeEventListener('focusout', leave)
    }
  }, [dropSelection])

  const clearLive = useCallback((): void => {
    liveTextRef.current = ''
    setLiveText('')
    setLiveError(false)
  }, [])

  const stopLive = useCallback((): void => {
    window.clearInterval(liveTimerRef.current)
    liveTimerRef.current = undefined
    liveAbortRef.current?.abort()
    liveAbortRef.current = null
    liveBusyRef.current = false
  }, [])

  const liveTick = useCallback(async (): Promise<void> => {
    const live = liveRef.current
    if (!live || liveBusyRef.current || liveFrozenRef.current || phaseRef.current !== 'recording') return
    let total = 0
    for (const chunk of chunksRef.current) total += chunk.length
    const overlapRaw = Math.round((live.overlapMs / 1_000) * rateRef.current)
    const from = Math.max(0, liveSentRef.current - overlapRaw)
    if (total - from < Math.round(0.5 * rateRef.current)) return
    const samples = resampleTo16k(sliceChunks(chunksRef.current, from, total), rateRef.current)
    liveSentRef.current = total
    liveBusyRef.current = true
    const controller = liveAbortRef.current ?? new AbortController()
    liveAbortRef.current = controller
    const form = new FormData()
    form.append('file', wavBlob(samples), 'voice.wav')
    try {
      const body = await liveVoice(form, controller.signal)
      if (controller.signal.aborted || controller !== liveAbortRef.current || phaseRef.current !== 'recording') return
      if (body.text.trim() !== '') {
        liveTextRef.current = appendHeard(liveTextRef.current, body.text.trim())
        setLiveText(liveTextRef.current)
      }
    } catch (failure) {
      if (controller.signal.aborted || controller !== liveAbortRef.current || phaseRef.current !== 'recording') return
      if (!isApiError(failure, 'voice_live_busy')) {
        liveFrozenRef.current = true
        setLiveError(true)
      }
    } finally {
      if (controller === liveAbortRef.current) liveBusyRef.current = false
    }
  }, [])

  const startLive = useCallback((): void => {
    const live = liveRef.current
    if (!live) return
    liveTextRef.current = ''
    liveSentRef.current = 0
    liveFrozenRef.current = false
    liveBusyRef.current = false
    liveAbortRef.current?.abort()
    liveAbortRef.current = new AbortController()
    setLiveText('')
    setLiveError(false)
    liveTimerRef.current = window.setInterval(() => { void liveTick() }, live.chunkMs)
  }, [liveTick])

  useEffect(() => {
    if (error?.kind !== 'notice') return
    const timer = setTimeout(() => setError(null), optionsRef.current?.noticeMs ?? 3_000)
    return () => clearTimeout(timer)
  }, [error])

  useEffect(() => {
    const quiet = (event: Event): void => {
      const box = targetRef.current.element()
      if (!box || !(event.target instanceof Node) || !box.contains(event.target)) return
      if (insertRef.current) insertRef.current.frozen = true
      setError(null)
    }
    document.addEventListener('input', quiet, true)
    return () => document.removeEventListener('input', quiet, true)
  }, [])

  const discard = useCallback((): void => {
    failedRef.current = null
    insertRef.current = null
    undoRef.current = null
    setEdited(false)
    setRetryable(false)
    setError(null)
    if (phaseRef.current === 'error') setPhase('idle')
  }, [])

  const stopCapture = useCallback((): { chunks: Float32Array[]; rate: number } => {
    window.clearInterval(timerRef.current)
    if (frameRef.current !== undefined) cancelAnimationFrame(frameRef.current)
    detachRef.current()
    detachRef.current = () => undefined
    for (const node of nodesRef.current.splice(0)) node.disconnect()
    for (const track of streamRef.current?.getTracks() ?? []) track.stop()
    streamRef.current = null
    void contextRef.current?.close().catch(() => undefined)
    contextRef.current = null
    void wakeRef.current?.release().catch(() => undefined)
    wakeRef.current = null
    return { chunks: chunksRef.current.splice(0), rate: rateRef.current }
  }, [])
  const resetRef = useRef(options?.resetKey)
  const sessionRef = useRef(0)
  useEffect(() => {
    if (resetRef.current === options?.resetKey) return
    resetRef.current = options?.resetKey
    sessionRef.current += 1
    phaseRef.current = 'idle'
    stopLive()
    stopCapture()
    uploadRef.current?.abort()
    setPhase('idle')
    setSeconds(0)
    setLevel(0)
    setError(null)
    setEdited(false)
    setRetryable(false)
    dropSelection()
    failedRef.current = null
    insertRef.current = null
    undoRef.current = null
    clearLive()
  }, [options?.resetKey, stopLive, stopCapture, dropSelection, clearLive])


  const apply = (text: string): void => {
    targetRef.current.setText(text)
  }

  /** Write into the gap this take opened; a local edit freezes it. */
  const applyInsert = (text: string): boolean => {
    const point = insertRef.current
    if (!point) return false
    if (point.frozen) return true
    const current = targetRef.current.text()
    const seen = point.pending.lastIndexOf(current)
    if (seen === -1) {
      point.frozen = true
      return false
    }
    const next = `${point.snapshot.slice(0, point.start)}${text}${point.snapshot.slice(point.start)}`
    point.applied = text
    point.written = next
    point.pending = [...point.pending.slice(Math.max(0, seen)), next]
    apply(next)
    return true
  }

  const send = useCallback(async (take: FailedTake): Promise<void> => {
    setPhase('transcribing')
    setError(null)
    setRetryable(false)
    const controller = new AbortController()
    uploadRef.current = controller
    const form = new FormData()
    form.append('scene', take.scene)
    if (take.mode === 'edit' && take.range) {
      form.append('selected', take.range.selected)
      form.append('file', take.blob, 'voice.wav')
      try {
        const outcome = await editSelection(form, controller.signal)
        if (controller.signal.aborted) return
        if (outcome.action === 'unchanged' || outcome.text.trim() === '') {
          setError({ message: '没找到要改的地方，原文没动。', detail: 'unchanged', kind: 'notice' })
          setRetryable(false)
          setPhase('error')
          return
        }
        if (targetRef.current.text() !== take.range.snapshot) {
          failedRef.current = null
          setError({ message: '输入框内容变了，重新选中再说。', detail: 'snapshot moved', kind: 'notice' })
          setRetryable(false)
          setPhase('error')
          return
        }
        undoRef.current = {
          ...take.range,
          selected: outcome.text,
          snapshot: take.range.snapshot,
          after: `${take.range.snapshot.slice(0, take.range.start)}${outcome.text}${take.range.snapshot.slice(take.range.end)}`,
        }
        cacheRef.current = null
        setSelectionChars(0)
        targetRef.current.replace(take.range.start, take.range.end, outcome.text)
        failedRef.current = null
        setEdited(true)
        setRetryable(false)
        setPhase('idle')
      } catch (failure) {
        if (controller.signal.aborted) return
        setError(editMessageOf(failure))
        setRetryable(transient(failure))
        setPhase('error')
      } finally {
        if (uploadRef.current === controller) uploadRef.current = null
      }
      return
    }

    form.append('file', take.blob, 'voice.wav')
    let sawDone = false
    let lastRaw: string | null = null
    try {
      await streamVoice(form, controller.signal, (frame) => {
        if (controller.signal.aborted) return
        if (frame.event === 'raw') {
          if (frame.text !== '') {
            lastRaw = frame.text
            applyInsert(frame.text)
            clearLive()
          }
        } else if (frame.event === 'delta') {
          if (frame.text !== '') applyInsert(frame.text)
        } else if (frame.event === 'done') {
          sawDone = true
          const raw = frame.raw ?? ''
          const polished = frame.polished ?? raw
          const polishedOk = frame.polishedOk === true && polished !== ''
          if (raw === '' && polished === '') {
            if (lastRaw !== null) applyInsert(lastRaw)
            clearLive()
            setError({ message: '这段没听清，再说一次。', detail: 'empty transcript', kind: 'notice' })
            setRetryable(false)
            setPhase('error')
            return
          }
          const finalText = polishedOk ? polished : raw || lastRaw || ''
          applyInsert(finalText)
          if (insertRef.current?.frozen) {
            clearLive()
            setError({ message: '输入框内容变了，这次结果没有覆盖。', detail: 'insert moved', kind: 'notice' })
            failedRef.current = null
            setRetryable(false)
            setPhase('error')
            return
          }
          clearLive()
          failedRef.current = null
          setRetryable(false)
          setError(null)
          setPhase('idle')
        } else if (frame.event === 'error') {
          throw frameError(frame)
        }
      }, optionsRef.current?.idleMs)
      if (controller.signal.aborted) return
      if (!sawDone) throw new ApiError('asr_failed', 502, 'stream ended early')
    } catch (failure) {
      if (controller.signal.aborted) return
      if (lastRaw !== null) applyInsert(lastRaw)
      clearLive()
      setError(messageOf(failure))
      setRetryable(transient(failure))
      setPhase('error')
    } finally {
      if (uploadRef.current === controller) uploadRef.current = null
    }
  }, [clearLive])


  const finish = useCallback(async (cancelled: boolean): Promise<void> => {
    if (phaseRef.current !== 'recording') return
    stopLive()
    setPhase(cancelled ? 'idle' : 'transcribing')
    const captured = stopCapture()
    setLevel(0)
    if (cancelled) {
      setSeconds(0)
      clearLive()
      return
    }
    let frames = 0
    for (const chunk of captured.chunks) frames += chunk.length
    const merged = new Float32Array(frames)
    let at = 0
    for (const chunk of captured.chunks) {
      merged.set(chunk, at)
      at += chunk.length
    }
    const samples = resampleTo16k(merged, captured.rate)
    const trimmed = trimSilence(samples, VOICE_RATE)
    setSeconds(0)
    if (trimmed.speechMs < SPEECH_MIN_MS) {
      clearLive()
      setError({ message: '没听到声音，再说一次。', detail: `speech ${Math.round(trimmed.speechMs)}ms`, kind: 'notice' })
      setRetryable(false)
      setPhase('error')
      return
    }
    const blob = wavBlob(trimmed.samples)
    const scene = targetRef.current.scene()
    const range = modeRef.current === 'edit' ? rangeRef.current : null
    if (modeRef.current === 'edit' && !range) {
      clearLive()
      setRetryable(false)
      setError({ message: '没选中要改的字，原文没动。', detail: 'no selection', kind: 'notice' })
      setPhase('error')
      return
    }
    const take: FailedTake = { blob, mode: modeRef.current, range, scene }
    failedRef.current = take
    await send(take)
  }, [stopCapture, send, stopLive, clearLive])

  const begin = useCallback(async (next: DictationMode, range: EditRange | null): Promise<void> => {
    const mySession = sessionRef.current
    if (phaseRef.current === 'starting' || phaseRef.current === 'recording' || phaseRef.current === 'transcribing') return
    failedRef.current = null
    setRetryable(false)
    clearLive()
    setError(null)
    setEdited(false)
    setSeconds(0)
    setMode(next)
    modeRef.current = next
    rangeRef.current = range
    if (next === 'insert') {
      const full = targetRef.current.text()
      insertRef.current = { start: targetRef.current.selection()?.start ?? full.length, snapshot: full, applied: '', written: full, pending: [full], frozen: false }
    } else {
      insertRef.current = null
    }
    setPhase('starting')
    if (!window.isSecureContext) {
      setError({ message: '这个地址不是 https，浏览器不给麦克风；换 https 地址打开。', detail: 'insecure context', kind: 'fault' })
      setPhase('error')
      return
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setError({ message: '这个浏览器打不开麦克风，换 Safari 或 Chrome 试试。', detail: 'getUserMedia missing', kind: 'fault' })
      setPhase('error')
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } })
      if (!mountedRef.current || sessionRef.current !== mySession) {
        for (const track of stream.getTracks()) track.stop()
        return
      }
      streamRef.current = stream
      let context: AudioContext
      try {
        context = new AudioContext({ sampleRate: VOICE_RATE })
      } catch {
        context = new AudioContext()
      }
      contextRef.current = context
      rateRef.current = context.sampleRate
      await context.resume()
      if (sessionRef.current !== mySession) {
        for (const track of stream.getTracks()) track.stop()
        void context.close().catch(() => undefined)
        return
      }
      if (context.state === 'suspended') await context.resume()
      if (!mountedRef.current || sessionRef.current !== mySession) {
        for (const track of stream.getTracks()) track.stop()
        void context.close().catch(() => undefined)
        return
      }
      const source = context.createMediaStreamSource(stream)
      const analyser = context.createAnalyser()
      analyser.fftSize = 512
      source.connect(analyser)
      const pcm = new Uint8Array(analyser.fftSize)
      const draw = (): void => {
        analyser.getByteTimeDomainData(pcm)
        let sum = 0
        for (const value of pcm) {
          const centred = (value - 128) / 128
          sum += centred * centred
        }
        setLevel((previous) => {
          const value = Math.min(1, Math.sqrt(sum / pcm.length) * 3)
          return Math.abs(value - previous) > 0.04 ? value : previous
        })
        frameRef.current = requestAnimationFrame(draw)
      }
      frameRef.current = requestAnimationFrame(draw)
      const node = await captureNode(context, chunksRef.current)
      if (!mountedRef.current || sessionRef.current !== mySession) {
        if (frameRef.current !== undefined) cancelAnimationFrame(frameRef.current)
        frameRef.current = undefined
        node.disconnect()
        source.disconnect()
        analyser.disconnect()
        for (const track of stream.getTracks()) track.stop()
        void context.close().catch(() => undefined)
        return
      }
      nodesRef.current = [source, analyser, node]
      source.connect(node)
      node.connect(context.destination)
      startedAtRef.current = performance.now()
      setPhase('recording')
      if (next === 'insert') startLive()
      timerRef.current = window.setInterval(() => {
        const elapsed = Math.floor((performance.now() - startedAtRef.current) / 1_000)
        setSeconds(elapsed)
        if (elapsed >= maxRef.current) void finish(false)
      }, 200)
      const onHidden = (): void => {
        if (document.visibilityState === 'hidden') void finish(false)
      }
      const onInterrupted = (): void => {
        if (context.state === 'interrupted') {
          void finish(false)
          return
        }
        if (context.state !== 'suspended') return
        // A screenshot suspends the context while the page stays visible; a
        // hidden tab already ends through the visibility handler.
        void context.resume().catch(() => undefined)
      }
      const onEnded = (): void => {
        if (phaseRef.current === 'recording') void finish(false)
      }
      document.addEventListener('visibilitychange', onHidden)
      context.addEventListener('statechange', onInterrupted)
      for (const track of stream.getAudioTracks()) track.addEventListener('ended', onEnded)
      detachRef.current = () => {
        document.removeEventListener('visibilitychange', onHidden)
        context.removeEventListener('statechange', onInterrupted)
        for (const track of stream.getAudioTracks()) track.removeEventListener('ended', onEnded)
      }
      keepAwake((lock) => { wakeRef.current = lock })
    } catch (failure) {
      if (!mountedRef.current || sessionRef.current !== mySession) return
      for (const track of streamRef.current?.getTracks() ?? []) track.stop()
      streamRef.current = null
      void contextRef.current?.close().catch(() => undefined)
      contextRef.current = null
      const name = (failure as Error).name
      setError(name === 'NotAllowedError' || name === 'SecurityError'
        ? { message: '麦克风权限被拒了，在浏览器的网站设置里允许麦克风，再点一次。', detail: name, kind: 'fault' as const }
        : name === 'NotFoundError'
          ? { message: '这台设备没有麦克风。', detail: name, kind: 'fault' as const }
          : { message: '麦克风没打开，再试一次。', detail: (failure as Error).message, kind: 'fault' as const })
      setPhase('error')
    }
  }, [finish, startLive, clearLive])

  const start = useCallback((): void => {
    const cached = validSelection()
    if (cached) {
      void begin('edit', cached)
      return
    }
    dropSelection()
    void begin('insert', null)
  }, [begin, validSelection, dropSelection])

  const retry = useCallback((): void => {
    const take = failedRef.current
    if (!take) return
    if (take.mode === 'insert') {
      const full = targetRef.current.text()
      const point = insertRef.current
      const reuse = point !== null && !point.frozen && point.applied !== '' && (full === point.written || point.pending.includes(full))
      if (!reuse) {
        insertRef.current = { start: targetRef.current.selection()?.start ?? full.length, snapshot: full, applied: '', written: full, pending: [full], frozen: false }
      }
    }
    void send(take)
  }, [send])

  const undo = useCallback((): void => {
    const snapshot = undoRef.current
    if (!snapshot) return
    undoRef.current = null
    setEdited(false)
    if (targetRef.current.text() !== snapshot.after) return
    targetRef.current.setText(snapshot.snapshot)
    targetRef.current.select(snapshot.start, snapshot.end)
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      sessionRef.current += 1
      phaseRef.current = 'idle'
      stopLive()
      stopCapture()
      uploadRef.current?.abort()
    }
  }, [stopCapture, stopLive])

  return {
    enabled,
    maxSeconds,
    phase,
    mode,
    seconds: duration(seconds),
    level,
    error,
    selectionChars,
    edited,
    retryable,
    discard,
    liveText,
    liveError,
    start,
    retry,
    undo,
    finish,
  }
}

export interface Dictation {
  enabled: boolean
  maxSeconds: number
  phase: DictationPhase
  mode: DictationMode
  seconds: string
  level: number
  error: DictationError | null
  selectionChars: number
  edited: boolean
  retryable: boolean
  discard: () => void
  liveText: string
  liveError: boolean
  start: () => void
  retry: () => void
  undo: () => void
  finish: (cancelled: boolean) => Promise<void>
}
