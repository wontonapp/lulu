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
