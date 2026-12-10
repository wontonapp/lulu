// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError, classifyError } from '../src/lib/api'
import { shouldRetry } from '../src/lib/query-retry'

afterEach(async () => {
  const network = await import('../src/lib/network')
  network.noteSuccess()
  for (const id of ['a', 'user', 't']) network.clearStream(id)
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('error classes', () => {
  it('separates transport, server, auth and business codes', () => {
    expect(classifyError(new ApiError('network', 0, 'x'))).toBe('transport')
    expect(classifyError(new ApiError('timeout', 0, 'x'))).toBe('transport')
    expect(classifyError(new ApiError('api_down', 503, 'x'))).toBe('server')
    expect(classifyError(new ApiError('internal', 500, 'x'))).toBe('server')
    expect(classifyError(new ApiError('unauthorized', 401, 'x'))).toBe('auth')
    expect(classifyError(new ApiError('rate_limited', 429, 'x'))).toBe('business')
    expect(classifyError(new ApiError('forbidden', 403, 'x'))).toBe('business')
    expect(classifyError(new Error('plain'))).toBe('business')
  })

  it('retries transport and 5xx but not 4xx or bugs', () => {
    expect(shouldRetry(0, new ApiError('timeout', 0, 'x'))).toBe(true)
    expect(shouldRetry(0, new ApiError('internal', 500, 'x'))).toBe(true)
    expect(shouldRetry(0, new ApiError('invalid_input', 400, 'x'))).toBe(false)
    expect(shouldRetry(0, new ApiError('unauthorized', 401, 'x'))).toBe(false)
    expect(shouldRetry(3, new ApiError('network', 0, 'x'))).toBe(false)
  })
})

describe('link watch', () => {
  it('probes a failing route and comes back without a browser online event', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const network = await import('../src/lib/network')
    network.noteFailure(new ApiError('timeout', 0, 'slow'))
    expect(network.getNetworkState().status).toBe('slow')
    network.noteFailure(new ApiError('network', 0, 'lost'))
    expect(network.getNetworkState().status).toBe('reconnecting')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(fetchMock).toHaveBeenCalledWith('/healthz', expect.objectContaining({ cache: 'no-store' }))
    expect(network.getNetworkState().status).toBe('reconnecting')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(network.getNetworkState().status).toBe('online')
  })
})

describe('recovery reasons', () => {
  it('does not call a lone 500 an outage when health is fine', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })))
    const network = await import('../src/lib/network')
    const before = network.getNetworkState().recovery
    network.noteFailure(new ApiError('internal', 500, 'boom'))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(network.getNetworkState().status).toBe('online')
    expect(network.getNetworkState().recovery).toBe(before)
  })
})

describe('probe discipline', () => {
  it('treats a gateway 502 as a confirmed outage', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })))
    const network = await import('../src/lib/network')
    const before = network.getNetworkState().recovery
    network.noteFailure(new ApiError('api_down', 502, 'boom'))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(network.getNetworkState().recovery).toBe(before + 1)
  })

  it('keeps 4xx without our body shape out of the retry classes', () => {
    expect(classifyError(new ApiError('internal', 413, 'HTTP 413'))).toBe('business')
    expect(classifyError(new ApiError('internal', 500, 'HTTP 500'))).toBe('server')
  })

  it('ignores a probe response that lands after the probe is stopped', async () => {
    vi.useFakeTimers()
    const response = Promise.withResolvers<Response>()
    vi.stubGlobal('fetch', vi.fn(() => response.promise))
    const network = await import('../src/lib/network')
    network.noteFailure(new ApiError('network', 0, 'lost'))
    await vi.advanceTimersByTimeAsync(1_000)
    window.dispatchEvent(new Event('offline'))
    expect(network.getNetworkState().status).toBe('offline')
    response.resolve(new Response('ok', { status: 200 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(network.getNetworkState().status).toBe('offline')
  })

  it('does not probe while the page is hidden and resumes on wake', async () => {
    vi.useFakeTimers()
    let hidden = false
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') })
    const fetchMock = vi.fn(async () => new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const network = await import('../src/lib/network')
    network.noteFailure(new ApiError('network', 0, 'lost'))
    hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(40_000)
    expect(fetchMock).not.toHaveBeenCalled()
    hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not let a stopped probe undo a recovery', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn((_path: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    }))
    vi.stubGlobal('fetch', fetchMock)
    const network = await import('../src/lib/network')
    network.noteFailure(new ApiError('network', 0, 'lost'))
    await vi.advanceTimersByTimeAsync(1_000)
    network.noteSuccess()
    await vi.advanceTimersByTimeAsync(0)
    expect(network.getNetworkState().status).toBe('online')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('runs one probe at a time and caps it at 5 s', async () => {
    vi.useFakeTimers()
    let signal: AbortSignal | undefined
    const fetchMock = vi.fn((_path: string, init: RequestInit) => {
      signal = init.signal ?? undefined
      return new Promise(() => undefined)
    })
    vi.stubGlobal('fetch', fetchMock)
    const network = await import('../src/lib/network')
    network.noteFailure(new ApiError('network', 0, 'lost'))
    await vi.advanceTimersByTimeAsync(1_000)
    network.probeNow()
    network.probeNow()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(signal?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(signal?.aborted).toBe(true)
  })
})

describe('stream registry', () => {

  it('only clears the status after health confirms, while the stream mark goes at once', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })))
    const network = await import('../src/lib/network')
    const before = network.getNetworkState().recovery
    network.noteFailure(new ApiError('network', 0, 'lost'))
    network.noteStream('user', 'reconnecting')
    expect(network.getNetworkState()).toMatchObject({ status: 'reconnecting', stream: 'reconnecting' })
    network.clearStream('user')
    expect(network.getNetworkState()).toMatchObject({ status: 'reconnecting', stream: 'live' })
    await vi.advanceTimersByTimeAsync(0)
    expect(network.getNetworkState()).toMatchObject({ status: 'online', stream: 'live' })
    expect(network.getNetworkState().recovery).toBe(before + 1)
  })

  it('keeps probing when the probe triggered by clearStream fails', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('', { status: 502 }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const network = await import('../src/lib/network')
    network.noteFailure(new ApiError('network', 0, 'lost'))
    network.noteStream('user', 'reconnecting')
    network.clearStream('user')
    await vi.advanceTimersByTimeAsync(0)
    expect(network.getNetworkState().status).toBe('reconnecting')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(network.getNetworkState().status).toBe('online')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('keeps the offline headline when a stream goes away', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
    const network = await import('../src/lib/network')
    network.noteFailure(new ApiError('network', 0, 'lost'))
    network.noteStream('user', 'reconnecting')
    network.clearStream('user')
    expect(network.getNetworkState()).toMatchObject({ status: 'offline', stream: 'live' })
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
  })

  it('is reconnecting while any stream is down', async () => {
    const network = await import('../src/lib/network')
    network.noteStream('a', 'reconnecting')
    network.noteStream('b', 'live')
    expect(network.getNetworkState().stream).toBe('reconnecting')
    network.clearStream('a')
    expect(network.getNetworkState().stream).toBe('live')
    network.clearStream('b')
    expect(network.getNetworkState().stream).toBe('live')
  })
})
