import { randomBytes } from 'node:crypto'
import type { ServerResponse } from 'node:http'

import type { QuerySpec } from './db.js'

const MAX_SUBS = 64
const HEARTBEAT_MS = 25_000

interface DocSub {
  kind: 'doc'
  path: string
}

interface QuerySub {
  kind: 'query'
  path: string
  spec: QuerySpec
}

type Sub = DocSub | QuerySub

interface Stream {
  id: string
  pageId: string
  viewerId: string
  res: ServerResponse
  subs: Map<string, Sub>
  readable: (path: string) => boolean
  readDoc: (path: string) => { exists: boolean; data?: unknown }
  query: (collection: string, spec: QuerySpec) => { id: string; data: unknown }[]
  timer: ReturnType<typeof setInterval>
}

export const SSE_HEADERS = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-store',
  connection: 'keep-alive',
  'x-accel-buffering': 'no',
}

const frame = (event: string, data: unknown): string => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`

/** Live snapshots and publish notices for open pages, one SSE connection per shell. */
export class PageStreams {
  readonly #streams = new Map<string, Stream>()
  readonly #byPage = new Map<string, Set<Stream>>()

  open(pageId: string, viewerId: string, res: ServerResponse, readable: Stream['readable'], readDoc: Stream['readDoc'], query: Stream['query']): string {
    const id = randomBytes(12).toString('hex')
    const stream: Stream = { id, pageId, viewerId, res, subs: new Map(), readable, readDoc, query, timer: setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS) }
    this.#streams.set(id, stream)
    if (!this.#byPage.has(pageId)) this.#byPage.set(pageId, new Set())
    this.#byPage.get(pageId)!.add(stream)
    res.write(frame('hello', { stream: id }))
    res.on('close', () => {
      clearInterval(stream.timer)
      this.#streams.delete(id)
      const set = this.#byPage.get(pageId)
      set?.delete(stream)
      if (set?.size === 0) this.#byPage.delete(pageId)
    })
    return id
  }

  owns(streamId: string, pageId: string, viewerId: string): boolean {
    const stream = this.#streams.get(streamId)
    return stream !== undefined && stream.pageId === pageId && stream.viewerId === viewerId
  }

  /** Adds a subscription and sends its first snapshot. Returns false when the stream is gone. */
  subscribe(streamId: string, sub: string, kind: unknown, rawPath: unknown, spec: QuerySpec): boolean {
    const stream = this.#streams.get(streamId)
    if (!stream) return false
    if (stream.subs.size >= MAX_SUBS) throw new Error('too_many_subscriptions')
    const path = String(rawPath ?? '')
    if (kind === 'doc') {
      if (path.split('/').length % 2 !== 0) throw new Error('bad_path')
      stream.subs.set(sub, { kind: 'doc', path })
      this.sendDoc(stream, sub, path)
      return true
    }
    if (path.split('/').length % 2 !== 1) throw new Error('bad_path')
    stream.subs.set(sub, { kind: 'query', path, spec })
    this.sendQuery(stream, sub, path, spec)
    return true
  }

  unsubscribe(streamId: string, sub: string): void {
    this.#streams.get(streamId)?.subs.delete(sub)
  }

  /** Ends connections of viewers a page no longer admits. */
  closeExcept(pageId: string, keep: (viewerId: string) => boolean): void {
    for (const stream of [...(this.#byPage.get(pageId) ?? [])]) {
      if (!keep(stream.viewerId)) this.close(stream.id)
    }
  }

  close(streamId: string): void {
    const stream = this.#streams.get(streamId)
    if (!stream) return
    clearInterval(stream.timer)
    stream.res.end()
  }

  /** A document changed; pushes it to doc subs and recomputes query subs it enters or leaves. */
  changed(pageId: string, path: string): void {
    for (const stream of this.#byPage.get(pageId) ?? []) {
      for (const [sub, spec] of stream.subs) {
        if (spec.kind === 'doc') {
          if (spec.path === path && stream.readable(path)) this.sendDoc(stream, sub, path)
          continue
        }
        const prefix = `${spec.path}/`
        const rest = path.slice(prefix.length)
        if (!path.startsWith(prefix) || rest === '' || rest.includes('/') || !stream.readable(path)) continue
        this.sendQuery(stream, sub, spec.path, spec.spec)
      }
    }
  }

  artifact(pageId: string, version: number): void {
    for (const stream of this.#byPage.get(pageId) ?? []) stream.res.write(frame('artifact', { version }))
  }

  private sendDoc(stream: Stream, sub: string, path: string): void {
    const doc = stream.readable(path) ? stream.readDoc(path) : { exists: false }
    stream.res.write(frame('db', { sub, kind: 'doc', path, exists: doc.exists, ...(doc.exists ? { data: doc.data } : {}) }))
  }

  private sendQuery(stream: Stream, sub: string, path: string, spec: QuerySpec): void {
    const docs = stream.query(path, spec).map((row) => ({ id: row.id, data: row.data }))
    stream.res.write(frame('db', { sub, kind: 'query', path, docs }))
  }
}
