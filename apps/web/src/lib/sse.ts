/**
 * Minimal EventSource-compatible parser plus a fetch transport.
 *
 * The shell owns reconnection (backoff, `Last-Event-ID`, abort) instead of
 * relying on `EventSource`, so a run stream can carry a resume header and the
 * same code path works for tests.
 */

export interface SseFrame {
  id?: string
  event?: string
  data: string
  retry?: number
}

export interface SseParser {
  push(chunk: string): void
  flush(): void
}

function parseBlock(block: string): SseFrame | null {
  const data: string[] = []
  let id: string | undefined
  let event: string | undefined
  let retry: number | undefined

  for (const line of block.split('\n')) {
    if (line.length === 0 || line.startsWith(':')) continue
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)

    switch (field) {
      case 'data':
        data.push(value)
        break
      case 'id':
        id = value
        break
      case 'event':
        event = value
        break
      case 'retry':
        if (/^\d+$/.test(value)) retry = Number(value)
        break
      default:
        break
    }
  }

  if (data.length === 0 && id === undefined && event === undefined && retry === undefined) {
    return null
  }

  const frame: SseFrame = { data: data.join('\n') }
  if (id !== undefined) frame.id = id
  if (event !== undefined) frame.event = event
  if (retry !== undefined) frame.retry = retry
  return frame
}

export function createSseParser(onFrame: (frame: SseFrame) => void): SseParser {
  let buffer = ''
  let started = false

  const drain = (final: boolean): void => {
    buffer = buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    let boundary = buffer.indexOf('\n\n')
    while (boundary !== -1) {
      const block = buffer.slice(0, boundary)
      buffer = buffer.slice(boundary + 2)
      const frame = parseBlock(block)
      if (frame) onFrame(frame)
      boundary = buffer.indexOf('\n\n')
    }
    if (final && buffer.length > 0) {
      const frame = parseBlock(buffer)
      if (frame) onFrame(frame)
      buffer = ''
    }
  }

  return {
    push(chunk: string): void {
      if (!started && chunk.length > 0) {
        started = true
        if (chunk.charCodeAt(0) === 0xfeff) chunk = chunk.slice(1)
      }
      buffer += chunk
      drain(false)
    },
    flush(): void {
      drain(true)
    },
  }
}

const browserOffline = (): boolean =>
  typeof window !== 'undefined' && typeof navigator !== 'undefined' && !navigator.onLine

/**
 * Every wait ends on abort, an explicit wake, or the browser coming back
 * online: callers that never pass `onConnection` still reconnect at once
 * instead of sitting out the backoff.
 */
function sleep(ms: number | null, signal: AbortSignal, register?: (wake: () => void) => void): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      if (typeof window !== 'undefined') window.removeEventListener('online', done)
      resolve()
    }
    const timer = ms === null ? undefined : setTimeout(done, ms)
    register?.(done)
    signal.addEventListener('abort', done, { once: true })
    if (typeof window !== 'undefined') window.addEventListener('online', done, { once: true })
  })
}

/** A stalled connection must show "连接断了" within this window, before mobile carriers give up. */
export const SSE_IDLE_MS = 18_000

export interface SseStreamOptions {
  url: string
  signal: AbortSignal
  lastEventId?: string | null
  /** Return `true` to stop reconnecting after a terminal event. */
  onFrame: (frame: SseFrame) => boolean | void
  onOpen?: () => void
  onError?: (error: unknown, attempt: number) => void
  onConnection?: (close: (immediate?: boolean) => void) => void
  fetchImpl?: typeof fetch
  baseDelayMs?: number
  maxDelayMs?: number
  /**
   * Reconnect when nothing (not even a keepalive comment) arrived for this
   * long. The API sends a keepalive every 15 s; a stalled server otherwise
   * leaves the stream open and silent forever.
   */
  idleMs?: number
  /** 0-this many ms of random delay after a deliberate local nudge. */
  nudgeDelayMs?: number
}

export async function streamSse(options: SseStreamOptions): Promise<void> {
  const {
    url,
    signal,
    onFrame,
    onOpen,
    onError,
    fetchImpl = fetch,
    baseDelayMs = 500,
    maxDelayMs = 8000,
    idleMs = SSE_IDLE_MS,
    nudgeDelayMs = 0,
  } = options

  let lastEventId = options.lastEventId ?? null
  let attempt = 0
  let terminal = false
  let retryFloor = 0

  let phase: 'connecting' | 'open' | 'sleep' = 'connecting'
  let active: AbortController | null = null
  let wakeSleep: (() => void) | null = null
  let immediate = false
  let nudged = false
  const nudge = (now = false): void => {
    // A handshake is already under way; online+visible often arrive together.
    if (now && phase === 'connecting') return
    if (now && phase === 'sleep') {
      wakeSleep?.()
      return
    }
    nudged = true
    if (now) immediate = true
    active?.abort()
  }

  while (!signal.aborted && !terminal) {
    immediate = false
    // Handed out every round: callers clear their copy in onError, and the
    // terminal exits below never reach here again, so a cleared one stays cleared.
    options.onConnection?.(nudge)
    if (browserOffline()) {
      // No timer: nothing to retry until the browser reports a network.
      phase = 'sleep'
      await sleep(null, signal, (wake) => { wakeSleep = wake })
      wakeSleep = null
      continue
    }
    phase = 'connecting'
    const connection = new AbortController()
    active = connection
    nudged = false
    let idleTimer: ReturnType<typeof setTimeout> | undefined
    const forward = (): void => connection.abort()
    signal.addEventListener('abort', forward, { once: true })
    const touch = (): void => {
      clearTimeout(idleTimer)
      idleTimer = setTimeout(() => connection.abort(), idleMs)
    }
    touch()
    try {
      const headers: Record<string, string> = { Accept: 'text/event-stream' }
      if (lastEventId) headers['Last-Event-ID'] = lastEventId

      const response = await fetchImpl(url, {
        method: 'GET',
        headers,
        credentials: 'include',
        cache: 'no-store',
        signal: connection.signal,
      })
      // The task switched while the request was in flight: this answer is
      // for the old stream and must not touch the new one.
      if (signal.aborted) break
      // A nudge landed in the same turn as the headers: the caller must not
      // see this aborted attempt as open, and no onError follows a nudge.
      if (connection.signal.aborted) {
        await response.body?.cancel().catch(() => undefined)
        throw new DOMException('aborted', 'AbortError')
      }

      if (!response.ok || !response.body) {
        const failure = new Error(`SSE responded ${response.status}`) as Error & { status?: number }
        failure.status = response.status
        // 401/403/404 will not heal by retrying; let the caller decide.
        if ([401, 403, 404].includes(response.status)) {
          onError?.(failure, attempt + 1)
          return
        }
        throw failure
      }

      phase = 'open'
      onOpen?.()
      attempt = 0

      const parser = createSseParser((frame) => {
        if (frame.id !== undefined) lastEventId = frame.id
        if (frame.retry !== undefined) retryFloor = Math.min(maxDelayMs, Math.max(50, frame.retry))
        if (frame.data.length === 0) return
        if (onFrame(frame) === true) terminal = true
      })

      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      try {
        while (!signal.aborted && !terminal) {
          const { value, done } = await reader.read()
          touch()
          if (signal.aborted) break
          if (done) {
            parser.flush()
            break
          }
          parser.push(decoder.decode(value, { stream: true }))
        }
      } finally {
        await reader.cancel().catch(() => undefined)
      }

      if (terminal || signal.aborted) break
      attempt += 1
      if (!nudged) onError?.(new Error('SSE stream closed'), attempt)
    } catch (error) {
      if (signal.aborted) break
      attempt += 1
      if (!nudged) onError?.(connection.signal.aborted ? new Error(`SSE idle for ${idleMs / 1000}s`) : error, attempt)
    } finally {
      clearTimeout(idleTimer)
      signal.removeEventListener('abort', forward)
      active = null
    }

    // Failed or cut off while offline: skip the backoff timer and wait at the top.
    if (browserOffline()) continue
    const now = immediate
    immediate = false
    const delay = now ? 0 : nudged && nudgeDelayMs > 0 ? Math.random() * nudgeDelayMs : Math.max(retryFloor, Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, attempt - 1)))
    const jittered = now ? 0 : nudged && nudgeDelayMs > 0 ? delay : delay * (0.8 + Math.random() * 0.4)
    phase = 'sleep'
    await sleep(jittered, signal, (wake) => { wakeSleep = wake })
    wakeSleep = null
    phase = 'connecting'
  }
}
