import type { FastifyReply, FastifyRequest } from 'fastify'

export interface ContentHeaders {
  size: number
  mtimeMs: number
  /** Strong validator; absent means a weak size/mtime validator. */
  sha256?: string
  /** One of the cache policies; immutable requires a verified sha256. */
  cache: string
  type: string
  name: string
  inline: boolean
}

export type Prepared =
  | { status: 304 }
  | { status: 416 }
  | { status: 200; start: 0; end: number }
  | { status: 206; start: number; end: number }


export function contentDisposition(kind: 'inline' | 'attachment', name: string): string {
  const ascii = name.replace(/[^\w.-]+/g, '_')
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

function matches(header: string, etag: string): boolean {
  const wanted = etag.replace(/^W\//, '')
  return header.split(',').some((one) => {
    const value = one.trim()
    return value === '*' || value.replace(/^W\//, '') === wanted
  })
}

/**
 * One range, one validator, one cache policy for every content route. The
 * caller still owns opening and streaming the file safely; this only decides
 * status, headers and the byte window.
 */
export function prepareContent(request: FastifyRequest, reply: FastifyReply, opts: ContentHeaders): Prepared {
  const etag = opts.sha256 ? `"${opts.sha256}"` : `W/"${opts.size}-${Math.round(opts.mtimeMs)}"`
  reply
    .header('accept-ranges', 'bytes')
    .header('etag', etag)
    .header('last-modified', new Date(opts.mtimeMs).toUTCString())
    .header('cache-control', opts.cache)
    .header('content-type', opts.type)
    .header('content-disposition', `${opts.inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(opts.name)}`)

  const none = request.headers['if-none-match']
  if (typeof none === 'string' && matches(none, etag)) {
    reply.code(304)
    return { status: 304 }
  }
  if (none === undefined) {
    const since = Date.parse(String(request.headers['if-modified-since'] ?? ''))
    if (Number.isFinite(since) && Math.floor(opts.mtimeMs / 1_000) * 1_000 <= since) {
      reply.code(304)
      return { status: 304 }
    }
  }
  if (opts.size === 0) {
    reply.header('content-length', 0)
    return { status: 200, start: 0, end: 0 }
  }

  const raw = request.headers.range
  let allowed = true
  const ifRange = request.headers['if-range']
  if (typeof raw === 'string' && typeof ifRange === 'string') {
    const date = Date.parse(ifRange)
    allowed = ifRange.trim().startsWith('"')
      ? matches(ifRange, etag) && !etag.startsWith('W/')
      : Number.isFinite(date) && Math.floor(opts.mtimeMs / 1_000) * 1_000 <= date
  }
  const parsed = typeof raw === 'string' && allowed ? /^bytes=(\d*)-(\d*)$/.exec(raw.trim()) : null
  if (!parsed) {
    reply.header('content-length', opts.size)
    return { status: 200, start: 0, end: opts.size - 1 }
  }
  const [, from, to] = parsed
  if (from === '' && to === '') {
    reply.code(416).header('content-range', `bytes */${opts.size}`)
    return { status: 416 }
  }
  let start = from === '' ? Math.max(0, opts.size - Number(to)) : Number(from)
  let end = from === '' || to === '' ? opts.size - 1 : Number(to)
  if (from !== '' && to !== '' && Number(from) > Number(to)) {
    reply.code(416).header('content-range', `bytes */${opts.size}`)
    return { status: 416 }
  }
  if (start >= opts.size || opts.size === 0) {
    reply.code(416).header('content-range', `bytes */${opts.size}`)
    return { status: 416 }
  }
  end = Math.min(end, opts.size - 1)
  reply
    .code(206)
    .header('content-range', `bytes ${start}-${end}/${opts.size}`)
    .header('content-length', end - start + 1)
  return { status: 206, start, end }
}
