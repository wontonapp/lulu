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

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      if (typeof window !== 'undefined') window.removeEventListener('online', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
    // A phone that comes back online should not sit out the backoff.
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
  onConnection?: (close: () => void) => void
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

  while (!signal.aborted && !terminal) {
    const connection = new AbortController()
    let nudged = false
    let idleTimer: ReturnType<typeof setTimeout> | undefined
    const forward = (): void => connection.abort()
    signal.addEventListener('abort', forward, { once: true })
    options.onConnection?.(() => {
      nudged = true
      connection.abort()
    })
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
    }

    const delay = nudged && nudgeDelayMs > 0 ? Math.random() * nudgeDelayMs : Math.max(retryFloor, Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, attempt - 1)))
    const jittered = nudged && nudgeDelayMs > 0 ? delay : delay * (0.8 + Math.random() * 0.4)
    await sleep(jittered, signal)
  }
}
