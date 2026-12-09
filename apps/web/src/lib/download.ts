import { notifyUnauthorized } from './api'

/** Downloads resume from the last byte and survive a dropped connection. */
export interface DownloadProgress {
  offset: number
  size: number
}

const active = new Map<string, number>()

class Failure extends Error {
  readonly retry: boolean

  constructor(message: string, retry: boolean) {
    super(message)
    this.retry = retry
  }
}

function human(failure: unknown): string {
  if (failure instanceof Failure) return failure.message
  const message = failure instanceof Error ? failure.message : String(failure)
  if (/Failed to fetch|network|load failed|timeout/i.test(message)) return '网络断了，再点一次接着下'
  return '下载出错，再点一次重试'
}

function open(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const timer = window.setTimeout(() => {
    URL.revokeObjectURL(url)
    active.delete(url)
  }, 60_000)
  active.set(url, timer)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.style.display = 'none'
  document.body.append(link)
  link.click()
  link.remove()
}

/** Drops all live object URLs, e.g. when the account or cache changes. */
export function forgetDownloads(): void {
  for (const [url, timer] of active) {
    window.clearTimeout(timer)
    URL.revokeObjectURL(url)
  }
  active.clear()
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  const timer = window.setTimeout(done, ms)
  function done(): void {
    window.clearTimeout(timer)
    signal?.removeEventListener('abort', done)
    resolve()
  }
  if (signal?.aborted) done()
  else signal?.addEventListener('abort', done, { once: true })
  return promise
}

function rangeOf(value: string | null): { start: number; end: number; total: number } | null {
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(value?.trim() ?? '')
  if (!match) return null
  const start = Number(match[1])
  const end = Number(match[2])
  const total = Number(match[3])
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && Number.isSafeInteger(total) && end >= start ? { start, end, total } : null
}

const strong = (etag: string | null): string | null => etag && !etag.startsWith('W/') ? etag : null

/** Fetches `url` in ranges, retrying from the received offset. */
export async function downloadFile(options: {
  url: string
  name: string
  size?: number
  onProgress?: (progress: DownloadProgress) => void
  signal?: AbortSignal
}): Promise<void> {
  const parts: ArrayBuffer[] = []
  let offset = 0
  let size = options.size ?? 0
  let etag: string | null = null
  let modified: string | null = null
  let type = ''
  let lastEmit = 0
  let reset = false

  const emit = (force = false): void => {
    const now = performance.now()
    if (!force && now - lastEmit < 100) return
    lastEmit = now
    options.onProgress?.({ offset, size })
  }

  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const headers: Record<string, string> = {}
      if (offset > 0) {
        headers.range = `bytes=${offset}-`
        const validator = strong(etag) ?? modified
        if (validator) headers['if-range'] = validator
      }
      const response = await fetch(options.url, { headers, credentials: 'same-origin', signal: options.signal })
      if (response.status === 401) {
        notifyUnauthorized()
        throw new Failure('登录过期了，重新登录后再试', false)
      }
      if (response.status === 416 && offset > 0 && !reset) {
        reset = true
        offset = 0
        parts.length = 0
        attempt -= 1
        continue
      }
      const first = response.headers.get('etag')
      if (response.status === 200) {
        offset = 0
        parts.length = 0
        etag = first
      } else if (response.status === 206) {
        if (offset === 0) throw new Failure('服务器回了半截文件，稍后再试', true)
        if (etag && first && etag !== first) {
          offset = 0
          parts.length = 0
          etag = first
          attempt -= 1
          continue
        }
        const range = rangeOf(response.headers.get('content-range'))
        if (!range || range.start !== offset) throw new Failure('续传位置对不上，稍后再试', true)
        if (size > 0 && range.total !== size) throw new Failure('文件在下载时变了，稍后再试', true)
        size = range.total
      } else if (response.status >= 500 || response.status === 408 || response.status === 429) {
        throw new Failure(`服务器忙（${response.status}），稍后再试`, true)
      } else {
        throw new Failure(`下载失败（${response.status}）`, false)
      }
      modified ??= response.headers.get('last-modified')
      if (!etag) etag = first
      type ||= response.headers.get('content-type')?.split(';')[0] ?? ''
      if (offset === 0) {
        const length = Number(response.headers.get('content-length') ?? '')
        size = Number.isSafeInteger(length) && length > 0 ? length : options.size ?? 0
      }
      emit(true)
      if (!response.body) {
        const blob = await response.blob()
        offset = blob.size
        emit(true)
        if (options.signal?.aborted) return
        open(type ? new Blob([blob], { type }) : blob, options.name)
        return
      }
      const reader = response.body.getReader()
      const expected = response.status === 206 ? rangeOf(response.headers.get('content-range'))! : null
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          parts.push(value.slice().buffer as ArrayBuffer)
          offset += value.byteLength
          if (expected && offset - expected.start > expected.end - expected.start + 1) break
          emit()
          if (options.signal?.aborted) return
        }
      } finally {
        reader.releaseLock()
      }
      if (expected && offset - expected.start !== expected.end - expected.start + 1) throw new Failure('下载中途断了，正在接着下', true)
      if (size > 0 && offset < size) throw new Failure('下载中途断了，正在接着下', true)
      if (size > 0 && offset > size) throw new Failure('文件在下载时变了，稍后再试', true)
      const blob = new Blob(parts, type ? { type } : {})
      emit(true)
      if (options.signal?.aborted) return
      open(blob, options.name)
      return
    } catch (failure) {
      if (options.signal?.aborted) return
      if (attempt === 3 || (failure instanceof Failure && !failure.retry)) {
        if (options.signal?.aborted) return
        throw new Error(options.signal?.aborted ? '下载已取消' : human(failure))
      }
      await sleep(600 * (attempt + 1), options.signal)
      if (options.signal?.aborted) return
    }
  }
}
