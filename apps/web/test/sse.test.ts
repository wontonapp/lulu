import { describe, expect, it, vi } from 'vitest'

import { SSE_IDLE_MS, streamSse, type SseFrame } from '../src/lib/sse'

/** A body that stays open and silent until the request is aborted, like a stalled server. */
function silentBody(signal: AbortSignal): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      signal.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')))
    },
  })
}

function bodyOf(text: string): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text))
      controller.close()
    },
  })
}

describe('streamSse', () => {
  it('stays quiet when the caller aborts while the fetch is unresolved', async () => {
    const controller = new AbortController()
    const deferred = Promise.withResolvers<Response>()
    let opened = 0
    let errors = 0
    const run = streamSse({
      url: '/x',
      signal: controller.signal,
      fetchImpl: (() => deferred.promise) as unknown as typeof fetch,
      onOpen: () => { opened += 1 },
      onError: () => { errors += 1 },
      onFrame: () => undefined,
    })
    controller.abort()
    deferred.resolve(new Response(bodyOf('id: 1\ndata: {}\n\n'), { status: 200 }))
    await run
    expect(opened).toBe(0)
    expect(errors).toBe(0)
  })

  it('reconnects with Last-Event-ID when the server goes silent', async () => {
    const seen: Array<string | null> = []
    let calls = 0
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      calls += 1
      seen.push(new Headers(init.headers).get('Last-Event-ID'))
      if (calls === 1) return new Response(bodyOf('id: 1\ndata: {"seq":1}\n\n'), { status: 200 })
      if (calls === 2) {
        // Delivers one event, then hangs without closing.
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('id: 2\ndata: {"seq":2}\n\n'))
            init.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')))
          },
        })
        return new Response(stream, { status: 200 })
      }
      if (calls === 3) return new Response(silentBody(init.signal!), { status: 200 })
      return new Response(bodyOf('id: 3\ndata: {"seq":3,"end":true}\n\n'), { status: 200 })
    }) as unknown as typeof fetch

    const frames: SseFrame[] = []
    const controller = new AbortController()
    await streamSse({
      url: '/events',
      signal: controller.signal,
      fetchImpl,
      idleMs: 40,
      baseDelayMs: 1,
      maxDelayMs: 2,
      onFrame: (frame) => {
        frames.push(frame)
        return frame.data.includes('"end"')
      },
    })

    expect(frames.map((f) => f.id)).toEqual(['1', '2', '3'])
    expect(seen).toEqual([null, '1', '2', '2'])
  })

  it('uses the 15–20 s idle window by default', () => {
    expect(SSE_IDLE_MS).toBeGreaterThanOrEqual(15_000)
    expect(SSE_IDLE_MS).toBeLessThanOrEqual(20_000)
  })

  it('reports the stall quickly, then opens again and clears on recovery', async () => {
    let calls = 0
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      calls += 1
      if (calls === 1) return new Response(silentBody(init.signal!), { status: 200 })
      return new Response(bodyOf('id: 2\ndata: {"seq":2,"end":true}\n\n'), { status: 200 })
    }) as unknown as typeof fetch
    const onError = vi.fn()
    let opens = 0
    const controller = new AbortController()
    await streamSse({
      url: '/events',
      signal: controller.signal,
      fetchImpl,
      idleMs: 20,
      baseDelayMs: 1,
      maxDelayMs: 2,
      onOpen: () => {
        opens += 1
      },
      onError,
      onFrame: (frame) => frame.data.includes('"end"'),
    })
    expect(onError).toHaveBeenCalledTimes(1)
    expect(String(onError.mock.calls[0]?.[0])).toContain('idle')
    expect(opens).toBe(2)
  })
})

it('reconnects quietly after a local nudge, within the jitter window', async () => {
  let close: (() => void) | null = null
  const at: number[] = []
  let calls = 0
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    calls += 1
    at.push(Date.now())
    if (calls === 1) {
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('id: 1\ndata: {"seq":1}\n\n'))
          init.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')))
        },
      }), { status: 200 })
    }
    return new Response(bodyOf('id: 2\ndata: {"end":true}\n\n'), { status: 200 })
  }) as unknown as typeof fetch
  const onError = vi.fn()
  await streamSse({
    url: '/events', signal: new AbortController().signal, fetchImpl, nudgeDelayMs: 120,
    onConnection: (shut) => { close = shut }, onError,
    onFrame: (frame) => {
      if (frame.data.includes('"end"')) return true
      close?.()
      return false
    },
  })
  expect(onError).not.toHaveBeenCalled()
  expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(0)
  expect(at[1]! - at[0]!).toBeLessThan(500)
})

it('reports the next failure honestly after a nudge', async () => {
  let close: (() => void) | null = null
  let calls = 0
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    calls += 1
    if (calls === 1) return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('id: 1\ndata: {"seq":1}\n\n'))
        init.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')))
      },
    }), { status: 200 })
    if (calls === 2) return new Response('', { status: 503 })
    return new Response(bodyOf('id: 2\ndata: {"end":true}\n\n'), { status: 200 })
  }) as unknown as typeof fetch
  const onError = vi.fn()
  await streamSse({
    url: '/events', signal: new AbortController().signal, fetchImpl, nudgeDelayMs: 1, baseDelayMs: 1,
    onConnection: (shut) => { close = shut }, onError,
    onFrame: (frame) => {
      if (frame.data.includes('"end"')) return true
      close?.()
      return false
    },
  })
  expect(onError).toHaveBeenCalled()
})
