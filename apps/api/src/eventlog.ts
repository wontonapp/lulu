import { appendFile, mkdir, open, readFile, rm, stat } from 'node:fs/promises'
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
/** Sees every task's events; callers attach once at start-up. */
export type GlobalEventListener = (taskId: string, event: AnyCellarEvent) => void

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
  readonly #all = new Set<GlobalEventListener>()
  readonly #loading = new Map<string, Promise<void>>()
  readonly #seq = new Map<string, number>()
  readonly #writing = new Map<string, Promise<void>>()
  readonly #index = new Map<string, JournalIndex>()
  readonly #recent: string[] = []
  readonly #starts = new Map<string, Map<string, number>>()
  /** Tasks with an SSE reader attached right now. */
  readonly #streams = new Map<string, number>()
  #stopped = false
  readonly #appending = new Set<Promise<unknown>>()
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
      if (oldest === undefined) break
      this.#index.delete(oldest)
      this.#starts.delete(oldest)
    }
  }

  #load(taskId: string): Promise<void> {
    if (this.#seq.has(taskId)) return Promise.resolve()
    const pending = this.#loading.get(taskId)
    if (pending) return pending
    const load = (async () => {
      try {
        await this.#ready
        let seq = 0
        let raw: Buffer
        try {
          raw = await readFile(this.#file(taskId))
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            // A new task still gets an empty index; appends extend it.
            this.#index.set(taskId, { offset: [], seq: [], size: 0 })
            this.#touch(taskId)
          } else {
            // Unreadable: leave it unindexed so later reads do full passes.
          }
          this.#seq.set(taskId, 0)
          return
        }
        const index = await this.#indexFile(taskId, raw, (event, length) => {
          seq = event.seq
          this.#keep(taskId, event, length)
        })
        this.#index.set(taskId, index)
        this.#touch(taskId)
        this.#seq.set(taskId, seq)
      } finally {
        this.#loading.delete(taskId)
      }
    })()
    this.#loading.set(taskId, load)
    return load
  }

  /** Remember a round's first seq; the oldest rounds are dropped past 4,000. */
  #noteStart(taskId: string, roundId: string, seq: number): void {
    let starts = this.#starts.get(taskId)
    if (!starts) {
      starts = new Map()
      this.#starts.set(taskId, starts)
    }
    starts.set(roundId, seq)

    while (starts.size > 4_000) {
      const oldest = starts.keys().next().value
      if (oldest === undefined) break
      starts.delete(oldest)
    }
  }

  /**
   * Parse a journal buffer into byte offsets. A trailing line without its
   * newline is terminated here so the next append starts on a clean line.
   */
  async #indexFile(taskId: string, raw: Buffer, onEvent?: (event: AnyCellarEvent, length: number) => void): Promise<JournalIndex> {
    const index: JournalIndex = { offset: [], seq: [], size: raw.length }
    let start = 0
    while (start < raw.length) {
      let end = raw.indexOf(10, start)
      if (end === -1) end = raw.length
      const line = raw.subarray(start, end).toString('utf8')
      if (line !== '') {
        const parsed = parseEvent(line)
        if (parsed.ok) {
          index.offset.push(start)
          index.seq.push(parsed.event.seq)
          if (parsed.event.kind === 'round.started') {
            this.#noteStart(taskId, (parsed.event.payload as EventPayloads['round.started']).roundId, parsed.event.seq)
          }
          onEvent?.(parsed.event, line.length)
        }
      }
      start = end + 1
    }
    if (!this.#stopped && raw.length > 0 && raw[raw.length - 1] !== 10) {
      await appendFile(this.#file(taskId), '\n', 'utf8')
      index.size = raw.length + 1
    }
    return index
  }

  /**
   * Re-read a journal into a fresh index, queued behind any pending append so
   * the offsets cannot race a write. `#indexFile` also refreshes round starts.
   */
  #rebuildIndex(taskId: string): Promise<JournalIndex | null> {
    // The read must itself wait for an in-flight append, or it indexes a file
    // the writer is still replacing.
    const queued = (this.#writing.get(taskId) ?? Promise.resolve()).then(async () => {
      try {
        const raw = await readFile(this.#file(taskId))
        const index = await this.#indexFile(taskId, raw)
        this.#index.set(taskId, index)
        // Frames and failed writes advance `#seq` without reaching disk; a
        // rebuild must never pull the allocator back.
        this.#seq.set(taskId, Math.max(this.#seq.get(taskId) ?? 0, index.seq.at(-1) ?? 0))
        this.#touch(taskId)
        return index
      } catch {
        return null
      }
    })
    const tail = queued.then(() => undefined)
    this.#writing.set(taskId, tail)
    void tail.finally(() => {
      if (this.#writing.get(taskId) === tail) this.#writing.delete(taskId)
    })
    return queued
  }
  #keep(taskId: string, event: AnyCellarEvent, length: number): void {
    if (event.kind === 'round.started') this.#noteStart(taskId, (event.payload as EventPayloads['round.started']).roundId, event.seq)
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
    const hit = this.#starts.get(taskId)?.get(roundId)
    if (hit !== undefined) return hit
    // Evicted or written before this process: rescan once.
    await this.#rebuildIndex(taskId)
    return this.#starts.get(taskId)?.get(roundId) ?? 0
  }

  append<K extends EventKind>(taskId: string, kind: K, payload: EventPayloads[K]): Promise<CellarEvent<K>> {
    // Restart frames describe this process, not the task history; replaying one
    // would disconnect a freshly opened page again.
    const journal = kind !== 'browser.frame' && kind !== 'server.restarting' && !this.#stopped
    const work = (async () => {
      await this.#load(taskId)
      const next = (this.#seq.get(taskId) ?? 0) + 1
      this.#seq.set(taskId, next)
      const event = createEvent(kind, payload, { seq: next })
      // Frames are large and only useful live; everything else is journaled.
      if (journal) {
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
        void settled.finally(() => {
          if (this.#writing.get(taskId) === settled) this.#writing.delete(taskId)
        })
        await settled
      }

      for (const listener of this.#listeners.get(taskId) ?? []) {
        try {
          listener(event as AnyCellarEvent)
        } catch {
          // One dead SSE socket must not stop the others.
        }
      }
      if (this.#all.size > 0) {
        const globals = [...this.#all]
        const seen = event as AnyCellarEvent
        // Outside append's path: a slow observer must not delay a reply.
        queueMicrotask(() => {
          for (const listener of globals) {
            // Unsubscribed while the microtask was queued.
            if (!this.#all.has(listener)) continue
            try {
              listener(taskId, seen)
            } catch {
              // One broken observer must not stop the others.
            }
          }
        })
      }
      return event
    })()
    if (journal) {
      this.#appending.add(work)
      void work.finally(() => this.#appending.delete(work)).catch(() => undefined)
    }
    return work
  }

  streamOpened(taskId: string): void {
    this.#streams.set(taskId, (this.#streams.get(taskId) ?? 0) + 1)
  }

  streamClosed(taskId: string): void {
    const left = (this.#streams.get(taskId) ?? 0) - 1
    if (left > 0) this.#streams.set(taskId, left)
    else this.#streams.delete(taskId)
  }

  /** Whether somebody is attached from this process (restarts clear it). */
  streamOpen(taskId: string): boolean {
    return this.#streams.has(taskId)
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

  /** One listener for every task; appends never wait for it. */
  subscribeAll(listener: GlobalEventListener): () => void {
    this.#all.add(listener)
    return () => {
      this.#all.delete(listener)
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
    // A pending append has not updated the index yet; let it land first.
    await this.#writing.get(taskId)
    let index = this.#index.get(taskId)
    if (index) {
      const size = await stat(this.#file(taskId)).then((info) => info.size).catch(() => -1)
      if (size >= 0 && size !== index.size) {
        await this.#rebuildIndex(taskId)
        index = this.#index.get(taskId)
      }
    } else {
      await this.#rebuildIndex(taskId)
      index = this.#index.get(taskId)
    }
    const tail = this.#tail.get(taskId) ?? []
    const end = tail.at(-1)?.seq ?? this.#seq.get(taskId) ?? 0
    const picked = new Map<number, AnyCellarEvent>()
    // The head only lacks the ones that were evicted, but it never holds frames.
    if (after < end || tail.length === 0) {


      if (index && index.seq.length > 0) {
        const first = firstAbove(index.seq, after)
        let last = first
        while (last - first < limit && last < index.seq.length) {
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
    this.#streams.delete(taskId)
    this.#seq.delete(taskId)
    this.#listeners.delete(taskId)
    this.#index.delete(taskId)
    this.#starts.delete(taskId)
    const at = this.#recent.indexOf(taskId)
    if (at >= 0) this.#recent.splice(at, 1)
  }

  /** Refuses new journal writes; replay/loading still completes. */
  stop(): void {
    this.#stopped = true
  }

  /** Waits for the directory, loads and queued writes until one shared deadline. */
  async settle(deadline = Date.now() + 3_000): Promise<void> {
    this.stop()
    const readyWait = Promise.withResolvers<void>()
    const readyTimer = setTimeout(readyWait.resolve, Math.max(0, deadline - Date.now()))
    await Promise.race([Promise.allSettled([this.#ready]), readyWait.promise])
    clearTimeout(readyTimer)
    for (;;) {
      const pending = [...this.#loading.values(), ...this.#writing.values(), ...this.#appending]
      if (pending.length === 0) return
      const remaining = deadline - Date.now()
      if (remaining <= 0) return
      const wait = Promise.withResolvers<void>()
      const timer = setTimeout(wait.resolve, remaining)
      await Promise.race([Promise.allSettled(pending), wait.promise])
      clearTimeout(timer)
    }
  }

  /** Drops memory and the on-disk journal after the task is gone. */
  async remove(taskId: string): Promise<void> {
    await this.#writing.get(taskId)
    this.#writing.delete(taskId)
    this.forget(taskId)
    await rm(this.#file(taskId), { force: true })
  }
}
