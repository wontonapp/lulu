// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { onUnauthorized } from '../src/lib/api'
import { downloadFile } from '../src/lib/download'

const stream = (...chunks: (string | Error)[]): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        if (chunk instanceof Error) {
          setTimeout(() => controller.error(chunk), 5)
          return
        }
        controller.enqueue(new TextEncoder().encode(chunk))
      }
      controller.close()
    },
  })

const blobs: Blob[] = []

beforeEach(() => {
  vi.useFakeTimers()
  blobs.length = 0
  URL.createObjectURL = vi.fn((blob: Blob) => {
    blobs.push(blob)
    return 'blob:test'
  })
  URL.revokeObjectURL = vi.fn()
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('document', {
    body: { append: vi.fn() },
    createElement: () => ({ style: {}, click: vi.fn(), remove: vi.fn() }),
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function run(promise: Promise<void>): Promise<void> {
  for (let step = 0; step < 30; step += 1) {
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(700)
  }
  await promise
}

describe('downloadFile', () => {
  it('resumes with If-Range and joins the bytes in order', async () => {
    const calls: Headers[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      calls.push(headers)
      if (!headers.has('range')) {
        return new Response(stream('abc', new Error('drop')), { status: 200, headers: { etag: '"v1"', 'last-modified': 'Mon, 01 Jan 2024 00:00:00 GMT', 'content-length': '6', 'content-type': 'text/plain' } })
      }
      return new Response(stream('def'), { status: 206, headers: { etag: '"v1"', 'content-range': 'bytes 3-5/6', 'content-type': 'text/plain' } })
    }))
    const progress: { offset: number; size: number }[] = []
    const promise = downloadFile({ url: '/f', name: 'f.txt', size: 6, onProgress: (one) => progress.push(one) })
    await run(promise)
    expect(calls[1]!.get('range')).toBe('bytes=3-')
    expect(calls[1]!.get('if-range')).toBe('"v1"')
    expect(await blobs[0]!.text()).toBe('abcdef')
    expect(blobs[0]!.type).toBe('text/plain')
    expect(progress.at(-1)).toEqual({ offset: 6, size: 6 })
  })

  it('starts over when the ETag changes', async () => {
    let call = 0
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      call += 1
      const headers = new Headers(init?.headers)
      if (call === 1) return new Response(stream('abc', new Error('drop')), { status: 200, headers: { etag: '"v1"', 'content-length': '6' } })
      if (call === 2) return new Response(stream('XYZ'), { status: 206, headers: { etag: '"v2"', 'content-range': 'bytes 3-5/6' } })
      expect(headers.get('range')).toBeNull()
      return new Response(stream('abcdef'), { status: 200, headers: { etag: '"v2"', 'content-length': '6' } })
    }))
    const promise = downloadFile({ url: '/f', name: 'f.txt' })
    await run(promise)
    expect(await blobs[0]!.text()).toBe('abcdef')
    expect(call).toBe(3)
  })

  it('rejects a mismatched Content-Range and starts over', async () => {
    let call = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      call += 1
      if (call === 1) return new Response(stream('abc', new Error('drop')), { status: 200, headers: { 'content-length': '6' } })
      if (call === 2) return new Response(stream('def'), { status: 206, headers: { 'content-range': 'bytes 4-5/6' } })
      return new Response(stream('abcdef'), { status: 200, headers: { 'content-length': '6' } })
    }))
    const promise = downloadFile({ url: '/f', name: 'f.txt' })
    await run(promise)
    expect(await blobs[0]!.text()).toBe('abcdef')
  })

  it('retries when the body ends before the declared length', async () => {
    let call = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      call += 1
      if (call === 1) return new Response(stream('abc'), { status: 200, headers: { 'content-length': '6' } })
      return new Response(stream('def'), { status: 206, headers: { 'content-range': 'bytes 3-5/6' } })
    }))
    const promise = downloadFile({ url: '/f', name: 'f.txt' })
    await run(promise)
    expect(await blobs[0]!.text()).toBe('abcdef')
  })

  it('restarts once on 416 and does not retry a 404', async () => {
    let call = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      call += 1
      if (call === 1) return new Response(stream('abc', new Error('drop')), { status: 200, headers: { 'content-length': '6' } })
      if (call === 2) return new Response('', { status: 416 })
      return new Response(stream('abcdef'), { status: 200, headers: { 'content-length': '6' } })
    }))
    const promise = downloadFile({ url: '/f', name: 'f.txt' })
    await run(promise)
    expect(await blobs[0]!.text()).toBe('abcdef')

    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })))
    await expect(downloadFile({ url: '/missing', name: 'x' })).rejects.toThrow('404')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('reports unauthorized and stops', async () => {
    const handler = vi.fn()
    onUnauthorized(handler)
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 401 })))
    await expect(downloadFile({ url: '/f', name: 'f' })).rejects.toThrow('登录')
    expect(handler).toHaveBeenCalledOnce()
  })

  it('shows only received bytes when the size is unknown', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream('abc'), { status: 200 })))
    const progress: { offset: number; size: number }[] = []
    await downloadFile({ url: '/f', name: 'f', onProgress: (one) => progress.push(one) })
    expect(progress.at(-1)).toEqual({ offset: 3, size: 0 })
  })

  it('leaves the backoff wait on abort', async () => {
    const controller = new AbortController()
    const fetch = vi.fn(async () => { throw new TypeError('Failed to fetch') })
    vi.stubGlobal('fetch', fetch)
    const promise = downloadFile({ url: '/f', name: 'f', signal: controller.signal })
    await vi.advanceTimersByTimeAsync(5)
    controller.abort()
    await vi.advanceTimersByTimeAsync(2_000)
    await promise
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('does nothing after an abort', async () => {
    const controller = new AbortController()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream('abc'), { status: 200, headers: { 'content-length': '3' } })))
    controller.abort()
    await downloadFile({ url: '/f', name: 'f', signal: controller.signal })
    expect(blobs).toHaveLength(0)
  expect(document.body.append).not.toHaveBeenCalled()
  })
})
