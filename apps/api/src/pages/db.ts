import { randomBytes } from 'node:crypto'

import type { DatabaseSync } from 'node:sqlite'

import { HttpError } from '../tasks.js'

const SEGMENT = /^[A-Za-z0-9_\-.~:@+]+$/
const MAX_SEGMENTS = 16
const MAX_PATH = 1000
const MAX_SEGMENT_BYTES = 200
const DOC_MAX_BYTES = 256 * 1024
const MAX_DOCS = 25_000
const PAGE_MAX_BYTES = 50 * 1024 * 1024
const LIMIT_MAX = 1000

export const WHERE_OPS = ['==', '!=', '<', '<=', '>', '>=', 'in', 'not-in', 'array-contains'] as const
export type WhereOp = (typeof WHERE_OPS)[number]

export interface Where {
  field: string
  op: WhereOp
  value: unknown
}

export interface QuerySpec {
  where?: Where[]
  orderBy?: { field: string; dir: 'asc' | 'desc' }
  limit?: number
}

export interface DocRow {
  id: string
  data: unknown
}

const isPlain = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** `collection/…/doc` path, slashes collapsed; throws the route's 400 on bad input. */
export function docPath(raw: unknown): string[] {
  if (typeof raw !== 'string') throw new HttpError(400, 'invalid_argument', '路径要是字符串')
  const path = raw.replace(/^\/+|\/+$/g, '')
  if (path === '' || path.length > MAX_PATH) throw new HttpError(400, 'invalid_argument', `路径要有 1–${MAX_PATH} 个字符`)
  const segs = path.split('/')
  if (segs.length > MAX_SEGMENTS || segs.length % 2 !== 0) throw new HttpError(400, 'invalid_argument', '文档路径要是 集合/文档 的偶数段')
  if (segs.some((seg) => !SEGMENT.test(seg) || seg === '.' || seg === '..' || Buffer.byteLength(seg) > MAX_SEGMENT_BYTES)) throw new HttpError(400, 'invalid_argument', `路径段只能有字母、数字和 _-.~:@+，每段最多 ${MAX_SEGMENT_BYTES} 字节：${path}`)
  return segs
}


export function collectionPath(raw: unknown): string[] {
  if (typeof raw !== 'string') throw new HttpError(400, 'invalid_argument', '路径要是字符串')
  const path = raw.replace(/^\/+|\/+$/g, '')
  if (path === '' || path.length > MAX_PATH) throw new HttpError(400, 'invalid_argument', `路径要有 1–${MAX_PATH} 个字符`)
  const segs = path.split('/')
  if (segs.length > MAX_SEGMENTS || segs.length % 2 !== 1) throw new HttpError(400, 'invalid_argument', '集合路径要是奇数段')
  if (segs.some((seg) => !SEGMENT.test(seg) || seg === '.' || seg === '..' || Buffer.byteLength(seg) > MAX_SEGMENT_BYTES)) throw new HttpError(400, 'invalid_argument', `路径段只能有字母、数字和 _-.~:@+，每段最多 ${MAX_SEGMENT_BYTES} 字节：${path}`)
  return segs
}

/** A document's path must sit directly under the collection, not deeper. */
export function docInCollection(coll: string[], doc: string[]): boolean {
  return doc.length === coll.length + 1 && coll.every((seg, index) => doc[index] === seg)
}

export function validateData(raw: unknown): Record<string, unknown> {
  if (!isPlain(raw)) throw new HttpError(400, 'invalid_argument', '文档要是 JSON 对象')
  const json = JSON.stringify(raw)
  if (Buffer.byteLength(json) > DOC_MAX_BYTES) throw new HttpError(400, 'invalid_argument', '单个文档最多 256 KB')
  return raw
}

export function validateQuery(raw: unknown): QuerySpec {
  if (raw === undefined || raw === null) return {}
  if (!isPlain(raw)) throw new HttpError(400, 'invalid_argument', '查询要是对象')
  const spec: QuerySpec = {}
  if (raw.where !== undefined) {
    if (!Array.isArray(raw.where) || raw.where.length > 10) throw new HttpError(400, 'invalid_argument', 'where 最多 10 条')
    for (const one of raw.where) {
      if (isPlain(one) && (one.op === 'in' || one.op === 'not-in') && (!Array.isArray(one.value) || one.value.length > 30)) throw new HttpError(400, 'invalid_argument', 'in / not-in 最多 30 个值')
    }
    spec.where = raw.where.map((one) => {
      if (!isPlain(one) || typeof one.field !== 'string' || typeof one.op !== 'string') throw new HttpError(400, 'invalid_argument', 'where 每条要有 field 和 op')
      if (!(WHERE_OPS as readonly string[]).includes(one.op)) throw new HttpError(400, 'invalid_argument', `不认识的 where 操作：${one.op}`)
      return { field: one.field, op: one.op as WhereOp, value: one.value }
    })
  }
  if (raw.orderBy !== undefined) {
    if (!isPlain(raw.orderBy) || typeof raw.orderBy.field !== 'string') throw new HttpError(400, 'invalid_argument', 'orderBy 要有 field')
    spec.orderBy = { field: raw.orderBy.field, dir: raw.orderBy.dir === 'desc' ? 'desc' : 'asc' }
  }
  if (raw.limit !== undefined) {
    const limit = Number(raw.limit)
    if (!Number.isInteger(limit) || limit < 1 || limit > LIMIT_MAX) throw new HttpError(400, 'invalid_argument', `limit 要是 1–${LIMIT_MAX} 的整数`)
    spec.limit = limit
  }
  return spec
}

const fieldOf = (data: unknown, path: string): unknown => {
  let value: unknown = data
  for (const part of path.split('.')) {
    if (!isPlain(value)) return undefined
    value = value[part]
  }
  return value
}

const equal = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right)

function matches(data: unknown, where: Where[]): boolean {
  return where.every((one) => {
    const value = fieldOf(data, one.field)
    if (one.op === '==') return equal(value, one.value)
    if (one.op === '!=') return !equal(value, one.value)
    if (one.op === 'in' || one.op === 'not-in') {
      if (!Array.isArray(one.value)) return one.op === 'not-in'
      const found = one.value.some((item) => equal(item, value))
      return one.op === 'in' ? found : !found
    }
    if (one.op === 'array-contains') return Array.isArray(value) && value.some((item) => equal(item, one.value))
    if (value === undefined || value === null) return false
    if (typeof value === 'number' && typeof one.value === 'number') {
      return one.op === '<' ? value < one.value : one.op === '<=' ? value <= one.value : one.op === '>' ? value > one.value : value >= one.value
    }
    if (typeof value === 'string' && typeof one.value === 'string') {
      return one.op === '<' ? value < one.value : one.op === '<=' ? value <= one.value : one.op === '>' ? value > one.value : value >= one.value
    }
    return false
  })
}

export function compareDocs(left: DocRow, right: DocRow, orderBy: NonNullable<QuerySpec['orderBy']>): number {
  const a = fieldOf(left.data, orderBy.field)
  const b = fieldOf(right.data, orderBy.field)
  const rank = (value: unknown): number => (value === undefined ? 1 : value === null ? 2 : 0)
  const missing = rank(a) - rank(b)
  if (missing !== 0) return missing
  const order = a === b ? 0 : (a as number) > (b as number) ? 1 : -1
  return orderBy.dir === 'desc' ? -order : order
}

export function mergeDeep(left: Record<string, unknown>, right: Record<string, unknown>): Record<string, unknown> {
  const out = { ...left }
  for (const [key, value] of Object.entries(right)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
    const before = Object.hasOwn(out, key) ? out[key] : undefined
    out[key] = isPlain(before) && isPlain(value) ? mergeDeep(before, value) : value
  }
  return out
}

type ExistingRow = { data_json: string; bytes: number; lease_holder: string | null; lease_expires_at: number | null }

export interface PageDbOptions {
  db: DatabaseSync
  pageStorageMax: (ownerId: string) => number
}

/** The page's own JSON document store; access rules stay in the route. */
export class PageDb {
  readonly #db: DatabaseSync
  readonly #storageMax: (ownerId: string) => number

  constructor(options: PageDbOptions) {
    this.#db = options.db
    this.#storageMax = options.pageStorageMax
  }

  get(pageId: string, path: string): { exists: boolean; data?: unknown } {
    const row = this.#db.prepare('SELECT data_json FROM page_db WHERE page_id = ? AND path = ?').get(pageId, path) as { data_json: string } | undefined
    return row ? { exists: true, data: JSON.parse(row.data_json) } : { exists: false }
  }

  /** Full replace, creating the document (and counting it against the limits) when absent. */
  set(pageId: string, ownerId: string, path: string, data: unknown): void {
    const clean = validateData(data)
    const existing = this.#existing(pageId, path)
    this.#write(pageId, ownerId, path, clean, existing)
  }

  /** Merge-write that requires the document; nested plain objects merge, everything else replaces. */
  update(pageId: string, ownerId: string, path: string, data: unknown): void {
    const clean = validateData(data)
    const existing = this.#existing(pageId, path)
    if (!existing) throw new HttpError(400, 'invalid_argument', '文档不存在，不能 update')
    this.#write(pageId, ownerId, path, mergeDeep(JSON.parse(existing.data_json) as Record<string, unknown>, clean), existing)
  }

  delete(pageId: string, path: string): boolean {
    return this.#db.prepare('DELETE FROM page_db WHERE page_id = ? AND path = ?').run(pageId, path).changes > 0
  }

  mintId(): string {
    return Array.from(randomBytes(20), (byte) => (byte % 36).toString(36)).join('')
  }

  add(pageId: string, ownerId: string, collection: string, data: unknown): string {
    const id = this.mintId()
    this.set(pageId, ownerId, `${collection}/${id}`, data)
    return id
  }

  /** Documents of one collection, filtered by `readable`, then ordered and limited. */
  query(pageId: string, collection: string, spec: QuerySpec, readable: (path: string) => boolean): DocRow[] {
    // Segment characters all sit between '/' and DEL, so a range bounds the
    // collection without LIKE's `_` wildcard surprises.
    const rows = this.#db
      .prepare('SELECT path, data_json FROM page_db WHERE page_id = ? AND path >= ? AND path < ? ORDER BY path ASC')
      .all(pageId, `${collection}/`, `${collection}\u007f`) as unknown as { path: string; data_json: string }[]
    const prefix = `${collection}/`
    let docs: DocRow[] = rows
      .filter((row) => {
        const rest = row.path.slice(prefix.length)
        return rest !== '' && !rest.includes('/') && readable(row.path)
      })
      .map((row) => ({ id: row.path.slice(prefix.length), data: JSON.parse(row.data_json) }))
    if (spec.where && spec.where.length > 0) docs = docs.filter((doc) => matches(doc.data, spec.where!))
    docs.sort((left, right) => (spec.orderBy ? compareDocs(left, right, spec.orderBy) : left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    if (spec.limit) docs = docs.slice(0, spec.limit)
    return docs
  }

  /** Set-if-free lease; an expired lease is free. No release verb: callers renew or let it lapse. */
  acquire(pageId: string, ownerId: string, path: string, holder: string, ttlRaw: unknown, data: unknown): { acquired: true; version: number; expiresAt: number; holder: string } | { acquired: false; expiresAt?: number } {
    const ttl = Math.min(600_000, Math.max(1_000, Number(ttlRaw) || 30_000))
    const now = Date.now()
    const existing = this.#existing(pageId, path)
    if (existing?.lease_holder && (existing.lease_expires_at ?? 0) > now && existing.lease_holder !== holder) {
      return { acquired: false, expiresAt: existing.lease_expires_at ?? undefined }
    }
    const value = mergeDeep(existing ? (JSON.parse(existing.data_json) as Record<string, unknown>) : {}, data === undefined ? {} : validateData(data))
    const version = this.#write(pageId, ownerId, path, value, existing)
    const expiresAt = now + ttl
    this.#db.prepare('UPDATE page_db SET lease_holder = ?, lease_expires_at = ? WHERE page_id = ? AND path = ?').run(holder, expiresAt, pageId, path)
    return { acquired: true, version, expiresAt, holder }
  }

  #existing(pageId: string, path: string): ExistingRow | undefined {
    return this.#db.prepare('SELECT data_json, length(CAST(data_json AS BLOB)) AS bytes, lease_holder, lease_expires_at FROM page_db WHERE page_id = ? AND path = ?').get(pageId, path) as ExistingRow | undefined
  }

  #write(pageId: string, ownerId: string, path: string, value: Record<string, unknown>, existing: ExistingRow | undefined): number {
    const json = JSON.stringify(value)
    const bytes = Buffer.byteLength(json)
    if (bytes > DOC_MAX_BYTES) throw new HttpError(400, 'invalid_argument', '单个文档最多 256 KB')
    if (!existing) {
      const count = this.#db.prepare('SELECT COUNT(*) AS count FROM page_db WHERE page_id = ?').get(pageId) as { count: number }
      if (count.count >= MAX_DOCS) throw new HttpError(409, 'quota_exceeded', `每个网页最多 ${MAX_DOCS} 个文档`)
    }
    this.#assertRoom(pageId, ownerId, bytes - (existing?.bytes ?? 0))
    this.#db
      .prepare(
        `INSERT INTO page_db (page_id, path, data_json, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (page_id, path) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at, version = version + 1`,
      )
      .run(pageId, path, json, Date.now())
    const row = this.#db.prepare('SELECT version FROM page_db WHERE page_id = ? AND path = ?').get(pageId, path) as { version: number }
    return row.version
  }

  bytes(pageId: string): number {
    const row = this.#db.prepare('SELECT COALESCE(SUM(length(CAST(data_json AS BLOB))), 0) AS bytes FROM page_db WHERE page_id = ?').get(pageId) as { bytes: number }
    return row.bytes
  }

  ownerBytes(ownerId: string): number {
    const row = this.#db
      .prepare('SELECT COALESCE(SUM(length(CAST(d.data_json AS BLOB))), 0) AS bytes FROM page_db d JOIN pages p ON p.id = d.page_id WHERE p.owner_id = ?')
      .get(ownerId) as { bytes: number }
    return row.bytes
  }

  dropPage(pageId: string): void {
    this.#db.prepare('DELETE FROM page_db WHERE page_id = ?').run(pageId)
  }

  #assertRoom(pageId: string, ownerId: string, delta: number): void {
    if (delta <= 0) return
    if (this.bytes(pageId) + delta > PAGE_MAX_BYTES) throw new HttpError(409, 'quota_exceeded', '这个网页的数据总共最多 50 MB，删一些再存')
    if (this.ownerBytes(ownerId) + delta > this.#storageMax(ownerId)) throw new HttpError(409, 'quota_exceeded', '作者的存储空间满了，暂时存不进去')
  }
}

