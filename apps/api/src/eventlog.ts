import { appendFile, mkdir, open, readFile, rm } from 'node:fs/promises'
import path from 'node:path'

import {
  createEvent,
  parseEvent,
  serializeEvent,
  type AnyCellarEvent,
  type CellarEvent,
  type EventKind,
  type EventPayloads,
} from '@cellar/shared'

export type EventListener = (event: AnyCellarEvent) => void

/** Recent events kept in heap per task; older ones are replayed from the journal. */
const TAIL_EVENTS = 400
const TAIL_BYTES = 2 * 1024 * 1024
/** Explicit task ids kept in a task's byte index; the rest fall back to full reads. */
const INDEXED_TASKS = 100

interface JournalIndex {
  /** Byte offset where each line starts, ascending. */
  offset: number[]
  /** `seq` of each line, ascending. */
  seq: number[]
  /** Bytes up to the end of the last written line. */
  size: number
}

/** First line whose seq is greater than `after`. */
function firstAbove(seqs: number[], after: number): number {
  let low = 0
  let high = seqs.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (seqs[mid]! <= after) low = mid + 1
    else high = mid
  }
  return low
}

/**
 * Per-task journal. `seq` is allocated and writes of one task are chained in
 * order, so lines land sorted and subscribers see ascending events before the
 * next write starts. Screenshot frames go to disk only; replay reads them back
 * from there. The in-heap tail is bounded and dropped when a task settles.
 *
 * Loading also records each line's byte offset and the seq of every
 * `round.started`, so replay from an old seq reads only that byte range instead
 * of the whole journal once per page.
 */
export class EventLog {
  readonly #dir: string
  readonly #tail = new Map<string, AnyCellarEvent[]>()
  readonly #bytes = new Map<string, number>()
  readonly #listeners = new Map<string, Set<EventListener>>()
  readonly #loading = new Map<string, Promise<void>>()
  readonly #seq = new Map<string, number>()
  readonly #writing = new Map<string, Promise<void>>()
  readonly #index = new Map<string, JournalIndex>()
  readonly #recent: string[] = []
  readonly #starts = new Map<string, Map<string, number>>()
  readonly #ready: Promise<string | undefined>

  constructor(dataDir: string) {
    this.#dir = path.join(dataDir, 'events')
    this.#ready = mkdir(this.#dir, { recursive: true, mode: 0o777 })
  }

  #file(taskId: string): string {
    return path.join(this.#dir, `${taskId}.jsonl`)
  }

  #touch(taskId: string): void {
    const at = this.#recent.indexOf(taskId)
    if (at >= 0) this.#recent.splice(at, 1)
    this.#recent.push(taskId)
    while (this.#recent.length > INDEXED_TASKS) {
      const oldest = this.#recent.shift()
      if (oldest !== undefined) this.#index.delete(oldest)
    }
  }

  #load(taskId: string): Promise<void> {
    if (this.#seq.has(taskId)) return Promise.resolve()
    const pending = this.#loading.get(taskId)
    if (pending) return pending
    const load = (async () => {
      await this.#ready
      let seq = 0
      const index: JournalIndex = { offset: [], seq: [], size: 0 }
      try {
        const raw = await readFile(this.#file(taskId))
        let start = 0
        while (start < raw.length) {
          let end = raw.indexOf(10, start)
          if (end === -1) end = raw.length
          const line = raw.subarray(start, end).toString('utf8')
          if (line !== '') {
            const parsed = parseEvent(line)
            if (parsed.ok) {
              seq = parsed.event.seq
              index.offset.push(start)
              index.seq.push(seq)
              this.#keep(taskId, parsed.event, line.length)
            }
          }
          start = end + 1
        }
        index.size = raw.length
        this.#index.set(taskId, index)
        this.#touch(taskId)
      } catch {
        // New task: no journal yet.
      }
      this.#seq.set(taskId, seq)
      this.#loading.delete(taskId)
    })()
    this.#loading.set(taskId, load)
    return load
  }

  #keep(taskId: string, event: AnyCellarEvent, length: number): void {
    if (event.kind === 'round.started') {
      const roundId = (event.payload as EventPayloads['round.started']).roundId
      let starts = this.#starts.get(taskId)
      if (!starts) {
        starts = new Map()
        this.#starts.set(taskId, starts)
      }
      starts.set(roundId, event.seq)
    }
    if (event.kind === 'browser.frame') return
    const tail = this.#tail.get(taskId) ?? []
    tail.push(event)
    let bytes = (this.#bytes.get(taskId) ?? 0) + length
    while (tail.length > TAIL_EVENTS || bytes > TAIL_BYTES) {
      const [dropped] = tail.splice(0, 1)
      bytes -= serializeEvent(dropped!).length
    }
    this.#tail.set(taskId, tail)
    this.#bytes.set(taskId, bytes)
  }

  async seq(taskId: string): Promise<number> {
    await this.#load(taskId)
    return this.#seq.get(taskId) ?? 0
  }

  /** Seq of the round's `round.started`, or 0 when the journal lacks it. */
  async startSeq(taskId: string, roundId: string): Promise<number> {
    await this.#load(taskId)
    return this.#starts.get(taskId)?.get(roundId) ?? 0
  }

  async append<K extends EventKind>(taskId: string, kind: K, payload: EventPayloads[K]): Promise<CellarEvent<K>> {
    await this.#load(taskId)
    const next = (this.#seq.get(taskId) ?? 0) + 1
    this.#seq.set(taskId, next)
    const event = createEvent(kind, payload, { seq: next })
    const line = `${serializeEvent(event)}\n`
    this.#keep(taskId, event as AnyCellarEvent, line.length)
    const write = (this.#writing.get(taskId) ?? Promise.resolve()).then(async () => {
      await this.#ready
      const index = this.#index.get(taskId)
      const start = index?.size ?? 0
      const bytes = Buffer.byteLength(line)
      await appendFile(this.#file(taskId), line, 'utf8')
      if (index) {
        index.offset.push(start)
        index.seq.push(next)
        index.size = start + bytes
        this.#touch(taskId)
      }
    })
    // One broken write must not stall the chain, but it must be visible.
    const settled = write.catch((error: unknown) => {
      // A half-written line leaves every later offset uncertain.
      this.#index.delete(taskId)
      console.error(`event log write failed: task ${taskId}, ${kind} #${next}`, error)
    })
    this.#writing.set(taskId, settled)
    await settled
    for (const listener of this.#listeners.get(taskId) ?? []) {
      try {
        listener(event as AnyCellarEvent)
      } catch {
        // One dead SSE socket must not stop the others.
      }
    }
    return event
  }

  subscribe(taskId: string, listener: EventListener): () => void {
    let set = this.#listeners.get(taskId)
    if (!set) {
      set = new Set()
      this.#listeners.set(taskId, set)
    }
    set.add(listener)
    return () => {
      set.delete(listener)
      if (set.size === 0) this.#listeners.delete(taskId)
    }
  }

  async #readRange(taskId: string, from: number, to: number): Promise<string> {
    const handle = await open(this.#file(taskId), 'r')
    try {
      const buffer = Buffer.allocUnsafe(Math.max(0, to - from))
      let filled = 0
      while (filled < buffer.length) {
        const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, from + filled)
        if (bytesRead === 0) break
        filled += bytesRead
      }
      return buffer.subarray(0, filled).toString('utf8')
    } finally {
      await handle.close()
    }
  }

  /** Events with seq > after, ascending, optionally stopping at `until`. */
  async history(taskId: string, after = 0, until?: number, limit = 5_000): Promise<AnyCellarEvent[]> {
    await this.#load(taskId)
    const tail = this.#tail.get(taskId) ?? []
    const end = tail.at(-1)?.seq ?? this.#seq.get(taskId) ?? 0
    const picked = new Map<number, AnyCellarEvent>()
    // The head only lacks the ones that were evicted, but it never holds frames.
    if (after < end || tail.length === 0) {
      const index = this.#index.get(taskId)
      if (index && index.seq.length > 0) {
        const first = firstAbove(index.seq, after)
        let last = first
        while (last < index.seq.length && picked.size < limit) {
          if (until !== undefined && index.seq[last]! > until) break
          last += 1
        }
        if (last > first) {
          try {
            const to = last < index.offset.length ? index.offset[last]! : index.size
            const block = await this.#readRange(taskId, index.offset[first]!, to)
            for (const line of block.split('\n')) {
              if (line === '') continue
              const parsed = parseEvent(line)
              if (!parsed.ok) continue
              const seq = parsed.event.seq
              if (seq <= after) continue
              if (until !== undefined && seq > until) break
              picked.set(seq, parsed.event)
            }
          } catch {
            // Journal gone or unreadable: whatever the tail still holds is all.
          }
        }
      } else {
        await this.#ready
        try {
          const raw = await readFile(this.#file(taskId), 'utf8')
          for (const line of raw.split('\n')) {
            if (picked.size >= limit) break
            if (line === '') continue
            const parsed = parseEvent(line)
            if (!parsed.ok) continue
            const seq = parsed.event.seq
            if (seq <= after) continue
            if (until !== undefined && seq > until) break
            picked.set(seq, parsed.event)
          }
        } catch {
          // Journal gone or unreadable: whatever the tail still holds is all.
        }
      }
    }
    for (const event of tail) {
      if (event.seq <= after) continue
      if (until !== undefined && event.seq > until) break
      picked.set(event.seq, event)
    }
    return [...picked.values()].sort((left, right) => left.seq - right.seq).slice(0, limit)
  }

  /** Events currently held in heap for a task (frames excluded). */
  resident(taskId: string): number {
    return this.#tail.get(taskId)?.length ?? 0
  }

  /** Drops the heap copy; later reads fall back to the journal. */
  release(taskId: string): void {
    this.#tail.delete(taskId)
    this.#bytes.delete(taskId)
  }

  forget(taskId: string): void {
    this.release(taskId)
    this.#seq.delete(taskId)
    this.#listeners.delete(taskId)
    this.#index.delete(taskId)
    this.#starts.delete(taskId)
    const at = this.#recent.indexOf(taskId)
    if (at >= 0) this.#recent.splice(at, 1)
  }

  /** Drops memory and the on-disk journal after the task is gone. */
  async remove(taskId: string): Promise<void> {
    await this.#writing.get(taskId)
    this.#writing.delete(taskId)
    this.forget(taskId)
    await rm(this.#file(taskId), { force: true })
  }
}
