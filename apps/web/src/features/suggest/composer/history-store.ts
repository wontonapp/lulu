import type { InputSuggestion, SuggestContext } from '../types'

/**
 * What the user actually sent, kept in this browser per account. Hits are
 * matched and ranked locally; nothing here costs a model call.
 */
export interface HistoryEntry {
  text: string
  useCount: number
  lastUsedAt: number
  /** Chat kind plus project or chat id, so a hit can rank higher where it was said. */
  scopes: string[]
  /** Hashes of the line that came right before it. */
  prevHashes: string[]
}

const LIMIT = 2_000
const TTL = 90 * 24 * 60 * 60_000
const MAX_CHARS = 300
const STORE = 'entries'

/** Private mode and some webviews have no IndexedDB; this keeps the session useful. */
const memory = new Map<string, Map<string, HistoryEntry>>()
const fallback = new Set<string>()

function hash(text: string): string {
  let value = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index)
    value = Math.imul(value, 0x01000193)
  }
  return (value >>> 0).toString(36)
}

/** Stored shape, or null when the line is not worth remembering. */
function request<T>(value: IDBRequest<T>): Promise<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>()
  value.onsuccess = () => resolve(value.result)
  value.onerror = () => reject(value.error)
  return promise
}

function done(transaction: IDBTransaction): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  transaction.oncomplete = () => resolve()
  transaction.onerror = () => reject(transaction.error)
  transaction.onabort = () => reject(transaction.error)
  return promise
}

/** Steps a cursor: `continue()` reuses the open request and fires it again. */
function walk(opened: IDBRequest<IDBCursorWithValue | null>, onRow: (cursor: IDBCursorWithValue) => boolean | void): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  opened.onsuccess = () => {
    const cursor = opened.result
    if (!cursor) {
      resolve()
      return
    }
    if (onRow(cursor) === false) {
      resolve()
      return
    }
    cursor.continue()
  }
  opened.onerror = () => reject(opened.error)
  return promise
}
/** Stored shape, or null when the line is not worth remembering. */
export function normalizeHistoryText(input: string): string | null {
  const text = input.replace(/\s+/g, ' ').trim()
  if (text.length < 2 || text.length > MAX_CHARS) return null
  if (/^[\p{P}\p{S}\s]+$/u.test(text)) return null
  if (/(?:sk-|ghp_|xoxb-|AKIA)[A-Za-z0-9_-]{10,}/.test(text)) return null
  if (/eyJ[\w-]+\.[\w-]+\./.test(text)) return null
  if (/(bearer\s+)?[A-Za-z0-9_-]{32,}/.test(text) && text.split(' ').length <= 3) return null
  return text
}

const opened = new Map<string, Promise<IDBDatabase | null>>()

function open(userId: string): Promise<IDBDatabase | null> {
  if (fallback.has(userId)) return Promise.resolve(null)
  const pending = opened.get(userId)
  if (pending) return pending
  const { promise, resolve } = Promise.withResolvers<IDBDatabase | null>()
  let creation: IDBOpenDBRequest
  try {
    creation = indexedDB.open(`atelier.suggest.history.${userId}`, 1)
  } catch {
    fallback.add(userId)
    resolve(null)
    return promise
  }
  creation.onupgradeneeded = () => {
    const store = creation.result.createObjectStore(STORE, { keyPath: 'text' })
    store.createIndex('lastUsedAt', 'lastUsedAt')
  }
  creation.onsuccess = () => resolve(creation.result)
  creation.onerror = () => {
    fallback.add(userId)
    resolve(null)
  }
  opened.set(userId, promise)
  return promise
}

function mem(userId: string): Map<string, HistoryEntry> {
  let map = memory.get(userId)
  if (!map) {
    map = new Map()
    memory.set(userId, map)
  }
  return map
}

async function prune(db: IDBDatabase, userId: string): Promise<void> {
  const cutoff = Date.now() - TTL
  const expired = db.transaction(STORE, 'readwrite')
  const store = expired.objectStore(STORE)
  await walk(store.index('lastUsedAt').openCursor(IDBKeyRange.upperBound(cutoff)), (cursor) => {
    cursor.delete()
  })
  await done(expired)
  const counted = db.transaction(STORE, 'readonly')
  const count = await request(counted.objectStore(STORE).count())
  await done(counted)
  if (count > LIMIT) await dropOldest(db, count - LIMIT)
}

async function dropOldest(db: IDBDatabase, extra: number): Promise<void> {
  const transaction = db.transaction(STORE, 'readwrite')
  const store = transaction.objectStore(STORE)
  let left = extra
  await walk(store.index('lastUsedAt').openCursor(), (cursor) => {
    cursor.delete()
    left -= 1
    return left > 0
  })
  await done(transaction)
}

/** Called on send; the account id keeps browsers with two logins apart. */
export async function rememberHistory(
  userId: string,
  input: { text: string; chatKind: SuggestContext['chatKind']; chatId: string | null; projectId: string | null; prevText?: string },
): Promise<void> {
  const text = normalizeHistoryText(input.text)
  if (!text) return
  const scope = `${input.chatKind}:${input.projectId ?? input.chatId ?? ''}`
  const prev = input.prevText ? hash(input.prevText.replace(/\s+/g, ' ').trim()) : null
  const db = await open(userId)
  if (!db) {
    const existing = mem(userId).get(text)
    mem(userId).set(text, {
      text,
      useCount: (existing?.useCount ?? 0) + 1,
      lastUsedAt: Date.now(),
      scopes: [...new Set([...(existing?.scopes ?? []), scope])],
      prevHashes: [...new Set([...(existing?.prevHashes ?? []), ...(prev ? [prev] : [])])].slice(-5),
    })
    pruneMemory(userId)
    return
  }
  const transaction = db.transaction(STORE, 'readwrite')
  const store = transaction.objectStore(STORE)
  const existing = await request(store.get(text))
  store.put({
    text,
    useCount: (existing?.useCount ?? 0) + 1,
    lastUsedAt: Date.now(),
    scopes: [...new Set([...(existing?.scopes ?? []), scope])].slice(-6),
    prevHashes: [...new Set([...(existing?.prevHashes ?? []), ...(prev ? [prev] : [])])].slice(-5),
  } satisfies HistoryEntry)
  await done(transaction)
  if (existing === undefined) void prune(db, userId).catch((error: unknown) => console.warn('suggest: history prune failed', error))
}

/** The fallback store keeps the same 90-day and 2000-row bounds. */
function pruneMemory(userId: string): void {
  const map = mem(userId)
  const cutoff = Date.now() - TTL
  for (const [text, row] of map) if (row.lastUsedAt < cutoff) map.delete(text)
  if (map.size <= LIMIT) return
  const oldest = [...map.values()].sort((left, right) => left.lastUsedAt - right.lastUsedAt)
  for (const row of oldest.slice(0, map.size - LIMIT)) map.delete(row.text)
}

async function all(userId: string): Promise<HistoryEntry[]> {
  const db = await open(userId)
  if (!db) return [...mem(userId).values()]
  const transaction = db.transaction(STORE, 'readonly')
  const rows = await request(transaction.objectStore(STORE).getAll())
  await done(transaction)
  return rows as HistoryEntry[]
}

/** Frecency bands; fresh lines rank high without a clock read per entry. */
function recency(lastUsedAt: number, now: number): number {
  const age = now - lastUsedAt
  if (age <= 3_600_000) return 100
  if (age <= 21_600_000) return 90
  if (age <= 86_400_000) return 70
  if (age <= 3 * 86_400_000) return 50
  if (age <= 7 * 86_400_000) return 30
  if (age <= 30 * 86_400_000) return 15
  return 5
}

/** Prefix hits continue the sentence; loose substring hits only fit a chip. */
export async function searchHistory(userId: string, ctx: SuggestContext): Promise<InputSuggestion[]> {
  const query = ctx.text
  if (query.length < 2 || query.includes('\n')) return []
  const now = Date.now()
  const scope = `${ctx.chatKind}:${ctx.projectId ?? ctx.chatId ?? ''}`
  const prev = ctx.lastUserMessage ? hash(ctx.lastUserMessage.replace(/\s+/g, ' ').trim()) : null
  const rows = await all(userId)
  return rows
    .flatMap((row): (InputSuggestion & { score: number })[] => {
      if (row.lastUsedAt < now - TTL) return []
      const prefix = row.text.startsWith(query) && row.text.length > query.length + 1
      if (!prefix && !row.text.includes(query)) return []
      const base = prefix ? 2 : 1.2
      const frecency = 0.6 * recency(row.lastUsedAt, now) + 0.4 * Math.min(100, Math.log1p(row.useCount) * 28)
      const boost = (row.scopes.includes(scope) ? 1.35 : 1) * (prev && row.prevHashes.includes(prev) ? 1.25 : 1)
      const score = base * frecency * boost
      return [{
        id: `history:${hash(row.text)}`,
        source: 'history',
        mode: prefix ? 'suffix' : 'replace',
        insertText: prefix && ctx.cursor >= ctx.text.length ? row.text.slice(query.length) : row.text,
        chipLabel: row.text,
        confidence: Math.min(1, score / 260),
        score,
      }]
    })
    .sort((left, right) => right.score - left.score)
    .slice(0, 3)
}

export async function clearHistory(userId: string): Promise<void> {
  memory.delete(userId)
  const db = await open(userId)
  if (!db) return
  const transaction = db.transaction(STORE, 'readwrite')
  await request(transaction.objectStore(STORE).clear())
  await done(transaction)
}

export async function historyCount(userId: string): Promise<number> {
  const db = await open(userId)
  if (!db) return mem(userId).size
  const transaction = db.transaction(STORE, 'readonly')
  const count = await request(transaction.objectStore(STORE).count())
  await done(transaction)
  return count
}
