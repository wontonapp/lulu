// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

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

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('stops during a backoff wait as soon as the signal aborts', async () => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const fetchImpl = vi.fn(async () => { throw new Error('Failed to fetch') })
  const run = streamSse({
    url: '/events', signal: controller.signal, fetchImpl: fetchImpl as unknown as typeof fetch, baseDelayMs: 1_000,
    onError: () => controller.abort(), onFrame: () => undefined,
  })
  await vi.advanceTimersByTimeAsync(0)
  expect(fetchImpl).toHaveBeenCalledTimes(1)
  await run
  await vi.advanceTimersByTimeAsync(1_000)
  expect(fetchImpl).toHaveBeenCalledTimes(1)
})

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
      ;(close as unknown as () => void)()
      return false
    },
  })
  expect(onError).not.toHaveBeenCalled()
  expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(0)
  expect(at[1]! - at[0]!).toBeLessThan(500)
})

it('reconnects without the nudge delay when the nudge is immediate', async () => {
  let close: ((immediate?: boolean) => void) | null = null
  const at: number[] = []
  let calls = 0
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    calls += 1
    at.push(Date.now())
    if (calls === 1) return new Response(silentBody(init.signal!), { status: 200 })
    return new Response(bodyOf('id: 2\ndata: {"end":true}\n\n'), { status: 200 })
  }) as unknown as typeof fetch
  await streamSse({
    url: '/events', signal: new AbortController().signal, fetchImpl, nudgeDelayMs: 500,
    onConnection: (shut) => { close = shut },
    onOpen: () => { close?.(true) },
    onFrame: (frame) => frame.data.includes('"end"'),
  })
  expect(at).toHaveLength(2)
  expect(at[1]! - at[0]!).toBeLessThan(100)
})

it('does not report an immediately-aborted response as open', async () => {
  let close: ((immediate?: boolean) => void) | null = null
  let calls = 0
  const open = vi.fn()
  const onError = vi.fn()
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    calls += 1
    if (calls === 1) {
      queueMicrotask(() => close?.())
      return new Response(silentBody(init.signal!), { status: 200 })
    }
    return new Response(bodyOf('id: 2\ndata: {"end":true}\n\n'), { status: 200 })
  }) as unknown as typeof fetch
  await streamSse({
    url: '/events', signal: new AbortController().signal, fetchImpl, baseDelayMs: 1,
    onConnection: (shut) => { close = shut }, onOpen: open, onError,
    onFrame: (frame) => frame.data.includes('"end"'),
  })
  expect(open).toHaveBeenCalledTimes(1)
  expect(onError).not.toHaveBeenCalled()
})

it('resumes the backoff when the connection woken from sleep fails again', async () => {
  vi.useFakeTimers()
  vi.spyOn(Math, 'random').mockReturnValue(0.5)
  const ready = Promise.withResolvers<void>()
  let close: ((immediate?: boolean) => void) | null = null
  let calls = 0
  const fetchImpl = (async () => {
    calls += 1
    if (calls <= 2) throw new Error('Failed to fetch')
    return new Response(bodyOf('id: 3\ndata: {"end":true}\n\n'), { status: 200 })
  }) as unknown as typeof fetch
  const run = streamSse({
    url: '/events', signal: new AbortController().signal, fetchImpl, baseDelayMs: 80,
    onConnection: (shut) => { close = shut; ready.resolve() }, onError: () => undefined,
    onFrame: (frame) => frame.data.includes('"end"'),
  })
  await ready.promise
  ;(close as unknown as (immediate?: boolean) => void)(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(calls).toBe(2)
  await vi.advanceTimersByTimeAsync(159)
  expect(calls).toBe(2)
  await vi.advanceTimersByTimeAsync(1)
  await run
  expect(calls).toBe(3)
})

it('uses the restart jitter after a successful wake, not zero', async () => {
  vi.useFakeTimers()
  vi.spyOn(Math, 'random').mockReturnValue(0.5)
  const woken = Promise.withResolvers<void>()
  let close: ((immediate?: boolean) => void) | null = null
  let calls = 0
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    calls += 1
    if (calls === 1) throw new Error('Failed to fetch')
    if (calls === 2) return new Response(silentBody(init.signal!), { status: 200 })
    return new Response(bodyOf('id: 3\ndata: {"end":true}\n\n'), { status: 200 })
  }) as unknown as typeof fetch
  const run = streamSse({
    url: '/events', signal: new AbortController().signal, fetchImpl, nudgeDelayMs: 300,
    onConnection: (shut) => { close = shut }, onError: () => undefined,
    onOpen: () => {
      if (calls === 2) woken.resolve()
    },
    onFrame: (frame) => frame.data.includes('"end"'),
  })
  await vi.advanceTimersByTimeAsync(0)
  ;(close as unknown as (immediate?: boolean) => void)(true)
  await woken.promise
  ;(close as unknown as () => void)()
  await vi.advanceTimersByTimeAsync(149)
  expect(calls).toBe(2)
  await vi.advanceTimersByTimeAsync(1)
  await run
  expect(calls).toBe(3)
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
      ;(close as unknown as () => void)()
      return false
    },
  })
  expect(onError).toHaveBeenCalled()
})

function setOnline(value: boolean): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(value)
}

it('waits offline without a timer and connects the moment online fires, with no onConnection', async () => {
  setOnline(false)
  vi.useFakeTimers()
  const fetchImpl = vi.fn(async () => new Response(bodyOf('id: 1\ndata: {"end":true}\n\n'), { status: 200 }))
  const run = streamSse({
    url: '/events', signal: new AbortController().signal, fetchImpl: fetchImpl as unknown as typeof fetch,
    onFrame: (frame) => frame.data.includes('"end"'),
  })
  await vi.advanceTimersByTimeAsync(120_000)
  expect(fetchImpl).not.toHaveBeenCalled()
  setOnline(true)
  window.dispatchEvent(new Event('online'))
  await vi.advanceTimersByTimeAsync(0)
  expect(fetchImpl).toHaveBeenCalledTimes(1)
  await run
})

it('skips the backoff when online fires during it, with no onConnection', async () => {
  vi.useFakeTimers()
  const fetchImpl = vi.fn()
    .mockRejectedValueOnce(new Error('Failed to fetch'))
    .mockImplementation(async () => new Response(bodyOf('id: 1\ndata: {"end":true}\n\n'), { status: 200 }))
  const run = streamSse({
    url: '/events', signal: new AbortController().signal, fetchImpl: fetchImpl as unknown as typeof fetch,
    baseDelayMs: 60_000, maxDelayMs: 60_000, onError: () => undefined,
    onFrame: (frame) => frame.data.includes('"end"'),
  })
  await vi.advanceTimersByTimeAsync(1_000)
  expect(fetchImpl).toHaveBeenCalledTimes(1)
  window.dispatchEvent(new Event('online'))
  await vi.advanceTimersByTimeAsync(0)
  expect(fetchImpl).toHaveBeenCalledTimes(2)
  await run
})

it('goes straight to the timerless offline wait when a failure lands while offline', async () => {
  vi.useFakeTimers()
  let fail: ((error: Error) => void) | null = null
  const fetchImpl = vi.fn()
    .mockImplementationOnce(async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) { fail = (error) => controller.error(error) },
    }), { status: 200 }))
    .mockImplementation(async () => new Response(bodyOf('id: 1\ndata: {"end":true}\n\n'), { status: 200 }))
  const run = streamSse({
    url: '/events', signal: new AbortController().signal, fetchImpl: fetchImpl as unknown as typeof fetch,
    onError: () => undefined,
    onFrame: (frame) => frame.data.includes('"end"'),
  })
  await vi.advanceTimersByTimeAsync(10)
  setOnline(false)
  fail!(new Error('network down'))
  await vi.advanceTimersByTimeAsync(0)
  expect(vi.getTimerCount()).toBe(0)
  setOnline(true)
  window.dispatchEvent(new Event('online'))
  await vi.advanceTimersByTimeAsync(0)
  expect(fetchImpl).toHaveBeenCalledTimes(2)
  await run
})

it('hands the nudge to onConnection again after every failed attempt, as use-task-stream relies on', async () => {
  // Same shape as use-task-stream: keep the nudge in a ref, clear it in onError.
  let ref: ((immediate?: boolean) => void) | null = null
  const refAtOpen: Array<boolean> = []
  let calls = 0
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    calls += 1
    if (calls === 1) throw new Error('Failed to fetch')
    if (calls === 2) return new Response(silentBody(init.signal!), { status: 200 })
    return new Response(bodyOf('id: 2\ndata: {"end":true}\n\n'), { status: 200 })
  }) as unknown as typeof fetch
  await streamSse({
    url: '/events', signal: new AbortController().signal, fetchImpl, baseDelayMs: 1, nudgeDelayMs: 1,
    onConnection: (nudge) => { ref = nudge },
    onError: () => { ref = null },
    onOpen: () => {
      refAtOpen.push(ref !== null)
      if (calls === 2) ref?.()
    },
    onFrame: (frame) => frame.data.includes('"end"'),
  })
  expect(refAtOpen).toEqual([true, true])
  expect(calls).toBe(3)
})

it('does not carry an immediate wake through an offline wait into the next backoff', async () => {
  vi.useFakeTimers()
  let wake: ((immediate?: boolean) => void) | null = null
  const fetchImpl = vi.fn()
    .mockImplementationOnce(async (_url: string, init: RequestInit) => new Response(silentBody(init.signal!), { status: 200 }))
    .mockRejectedValueOnce(new Error('Failed to fetch'))
    .mockImplementation(async () => new Response(bodyOf('id: 1\ndata: {"end":true}\n\n'), { status: 200 }))
  const run = streamSse({
    url: '/events', signal: new AbortController().signal, fetchImpl: fetchImpl as unknown as typeof fetch,
    baseDelayMs: 60_000, maxDelayMs: 60_000, onError: () => undefined,
    onConnection: (nudge) => { wake = nudge },
    onFrame: (frame) => frame.data.includes('"end"'),
  })
  await vi.advanceTimersByTimeAsync(10)
  setOnline(false)
  wake!(true)
  await vi.advanceTimersByTimeAsync(0)
  setOnline(true)
  window.dispatchEvent(new Event('online'))
  await vi.advanceTimersByTimeAsync(1_000)
  expect(fetchImpl).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(120_000)
  expect(fetchImpl).toHaveBeenCalledTimes(3)
  await run
})
