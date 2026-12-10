import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import createDOMPurify from 'dompurify'
import { JSDOM } from 'jsdom'
import type { DatabaseSync } from 'node:sqlite'

import { HttpError } from '../tasks.js'

const MAX_BYTES = 20 * 1024 * 1024
const SVG_BYTES = 2 * 1024 * 1024
const CODE_BYTES = 16 * 1024 * 1024
const MAX_FILES = 100
const PAGE_MAX_BYTES = 200 * 1024 * 1024
const MAX_NAME = 200

/** The closed type set of assets.d.ts. */
const TYPES = new Set([
  'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml', 'video/mp4', 'video/webm', 'application/pdf',
  'font/woff2', 'font/woff', 'font/ttf', 'font/otf',
  'text/csv', 'text/markdown', 'application/json', 'text/plain', 'text/css', 'text/javascript',
])
const TEXT_TYPES = new Set(['text/csv', 'text/markdown', 'application/json', 'text/plain', 'text/css', 'text/javascript'])
const BINARY_LIMIT = (type: string): number => (type === 'image/svg+xml' ? SVG_BYTES : type === 'text/css' || type === 'text/javascript' ? CODE_BYTES : MAX_BYTES)

const purifier = createDOMPurify(new JSDOM('').window)
const SVG_OPTIONS = {
  USE_PROFILES: { svg: true, svgFilters: true },
  FORBID_TAGS: ['style', 'foreignObject', 'a', 'link', 'animate', 'animateMotion', 'animateTransform', 'set', 'script'],
  FORBID_ATTR: ['style'],
  ALLOW_DATA_ATTR: false,
  KEEP_CONTENT: false,
}

/**
 * Sanitises with DOMPurify (MPL-2.0 OR Apache-2.0) against its SVG profile,
 * then drops every URL that is not an in-document reference: an asset is shown
 * through `<img>`, so external `<use>` and `data:` images would not resolve
 * reliably. Re-serialised as XML to keep SVG's case-sensitive names.
 */
export function sanitizeSvg(text: string): string {
  const start = /<svg[\s>]/i.exec(text)
  if (!start) throw new HttpError(415, 'unsupported_type', 'SVG 里没有 <svg>')
  const cleaned = purifier.sanitize(text.slice(start.index).replace(/<!DOCTYPE[\s\S]*?\]>/gi, ''), SVG_OPTIONS)
  let document: Document
  try {
    document = new JSDOM(cleaned, { contentType: 'image/svg+xml' }).window.document
  } catch {
    throw new HttpError(415, 'unsupported_type', 'SVG 不是合法 XML')
  }
  const root = document.documentElement
  if (root.tagName.toLowerCase() !== 'svg') throw new HttpError(415, 'unsupported_type', 'SVG 里没有 <svg>')
  for (const element of [root, ...root.querySelectorAll('*')]) {
    for (const attr of [...element.attributes]) {
      const name = attr.name.toLowerCase()
      if ((name === 'href' || name === 'xlink:href') && !attr.value.startsWith('#')) {
        element.removeAttributeNode(attr)
        continue
      }
      const urls = [...attr.value.matchAll(/url\s*\(([^)]*)(?:\)|$)/gi)]
      if (urls.length > 0 && urls.some((match) => !match[1]!.trim().startsWith('#'))) element.removeAttributeNode(attr)
    }
  }
  return root.outerHTML
}

export interface AssetRow {
  id: string
  page_id: string
  name: string
  content_type: string
  bytes: number
  created_at: number
  uploader: string
}

export interface AssetInfo {
  id: string
  contentType: string
  name: string
  sizeBytes: number
  createdAt: string
  url: string
}

const isPlain = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

export interface AssetStoreOptions {
  db: DatabaseSync
  blobsDir: string
  ownerUsed: (ownerId: string) => number
  ownerMax: (ownerId: string) => number
}

/** Content-addressed page assets; a page's row is the claim, the file goes with the last claim. */
export class PageAssets {
  readonly #db: DatabaseSync
  readonly #dir: string
  readonly #ownerUsed: (ownerId: string) => number
  readonly #ownerMax: (ownerId: string) => number

  constructor(options: AssetStoreOptions) {
    this.#db = options.db
    this.#dir = options.blobsDir
    this.#ownerUsed = options.ownerUsed
    this.#ownerMax = options.ownerMax
  }

  async upload(pageId: string, ownerId: string, uploader: string, name: unknown, type: unknown, content: Buffer): Promise<AssetInfo> {
    if (content.length === 0) throw new HttpError(400, 'invalid_request', '文件是空的')
    const cleanName = (typeof name === 'string' ? name : '').split(/[\\/]/).pop()!.trim().slice(0, MAX_NAME) || 'file'
    const rawType = typeof type === 'string' ? type.trim() : ''
    if (rawType.includes(';')) throw new HttpError(415, 'unsupported_type', '内容类型只写裸类型，不带参数')
    const contentType = rawType.toLowerCase()
    if (!TYPES.has(contentType)) throw new HttpError(415, 'unsupported_type', `不认识的素材类型${rawType ? `：${rawType}` : ''}`)
    if (content.length > BINARY_LIMIT(contentType)) {
      throw new HttpError(413, 'too_large', contentType === 'image/svg+xml' ? 'SVG 最多 2 MB' : contentType === 'text/css' || contentType === 'text/javascript' ? '这个类型最多 16 MB' : '这个类型最多 20 MB')
    }
    const text = content.toString('utf8')
    const looksMarkup = text.replace(/^\uFEFF/, '').trimStart().startsWith('<')
    if (TEXT_TYPES.has(contentType)) {
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(content)
      } catch {
        throw new HttpError(400, 'invalid_request', '文本素材要是 UTF-8')
      }
      if ((contentType === 'text/css' || contentType === 'text/javascript') && looksMarkup) {
        throw new HttpError(415, 'unsupported_type', '样式和脚本不能以标签开头')
      }
    } else if (looksMarkup && contentType !== 'image/svg+xml') {
      throw new HttpError(415, 'unsupported_type', '这个类型不以标签开头；SVG 要用 image/svg+xml')
    }

    const files = this.#db.prepare('SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS bytes FROM page_assets WHERE page_id = ?').get(pageId) as { count: number; bytes: number }
    if (files.count >= MAX_FILES) throw new HttpError(409, 'quota_or_state', `每个网页最多 ${MAX_FILES} 个素材`)
    if (files.bytes + content.length > PAGE_MAX_BYTES) throw new HttpError(409, 'quota_or_state', '这个网页的素材总共最多 200 MB')

    const body = contentType === 'image/svg+xml' ? Buffer.from(sanitizeSvg(text), 'utf8') : content
    if (body.length > BINARY_LIMIT(contentType)) throw new HttpError(413, 'too_large', '清理后的文件仍然太大')

    const used = this.#ownerUsed(ownerId)
    if (used + body.length > this.#ownerMax(ownerId)) throw new HttpError(409, 'quota_or_state', '作者的存储空间满了，暂时传不进去')

    const id = randomBytes(16).toString('hex')
    const shard = path.join(this.#dir, id.slice(0, 2))
    await mkdir(shard, { recursive: true, mode: 0o755 })
    const file = path.join(shard, id)
    const temp = `${file}.${randomUUID()}.tmp`
    await writeFile(temp, body, { mode: 0o644 })
    await rename(temp, file)
    await writeFile(`${file}.json`, JSON.stringify({ type: contentType, name: cleanName }), { mode: 0o644 })
    try {
      const row: AssetRow = { id, page_id: pageId, name: cleanName, content_type: contentType, bytes: body.length, created_at: Date.now(), uploader }
      this.#db.prepare('INSERT INTO page_assets (id, page_id, name, content_type, bytes, created_at, uploader) VALUES (?, ?, ?, ?, ?, ?, ?)').run(row.id, row.page_id, row.name, row.content_type, row.bytes, row.created_at, row.uploader)
      return this.#info(row)
    } catch (error) {
      if (!this.#db.prepare('SELECT 1 FROM page_assets WHERE id = ?').get(id)) await this.#dropFile(id).catch(() => undefined)
      throw error
    }
  }

  list(pageId: string): AssetRow[] {
    return this.#db.prepare('SELECT * FROM page_assets WHERE page_id = ? ORDER BY created_at ASC, id ASC').all(pageId) as unknown as AssetRow[]
  }

  used(pageId: string): { files: number; bytes: number } {
    return this.#db.prepare('SELECT COUNT(*) AS files, COALESCE(SUM(bytes), 0) AS bytes FROM page_assets WHERE page_id = ?').get(pageId) as { files: number; bytes: number }
  }

  async remove(pageId: string, ref: unknown, viewerId: string, admin: boolean): Promise<boolean> {
    const id = typeof ref === 'string' ? ref.replace(/^.*\/_blob\//, '').split(/[?#]/)[0] : isPlain(ref) && typeof ref.id === 'string' ? ref.id : ''
    if (!id) throw new HttpError(400, 'invalid_request', '要带素材 id 或 url')
    const row = this.#db.prepare('SELECT * FROM page_assets WHERE id = ? AND page_id = ?').get(id, pageId) as AssetRow | undefined
    if (!row) return false
    if (!admin && row.uploader !== viewerId) throw new HttpError(403, 'not_uploader', '只能删自己传的素材')
    this.#db.prepare('DELETE FROM page_assets WHERE id = ? AND page_id = ?').run(id, pageId)
    const left = this.#db.prepare('SELECT 1 FROM page_assets WHERE id = ?').get(id)
    if (!left) await this.#dropFile(id)
    return true
  }

  ownerBytes(ownerId: string): number {
    const row = this.#db
      .prepare('SELECT COALESCE(SUM(a.bytes), 0) AS bytes FROM page_assets a JOIN pages p ON p.id = a.page_id WHERE p.owner_id = ?')
      .get(ownerId) as { bytes: number }
    return row.bytes
  }

  blobFile(id: string): string {
    return path.join(this.#dir, id.slice(0, 2), id)
  }

  async dropPage(pageId: string): Promise<void> {
    const ids = this.list(pageId).map((row) => row.id)
    this.#db.prepare('DELETE FROM page_assets WHERE page_id = ?').run(pageId)
    for (const id of ids) if (!this.#db.prepare('SELECT 1 FROM page_assets WHERE id = ?').get(id)) await this.#dropFile(id)
  }

  async #dropFile(id: string): Promise<void> {
    await rm(this.blobFile(id), { force: true })
    await rm(`${this.blobFile(id)}.json`, { force: true })
  }

  #info(row: AssetRow): AssetInfo {
    return { id: row.id, contentType: row.content_type, name: row.name, sizeBytes: row.bytes, createdAt: new Date(row.created_at).toISOString(), url: `/_blob/${row.id}` }
  }
}

export { MAX_BYTES as ASSET_MAX_BYTES, MAX_FILES as ASSET_MAX_FILES, PAGE_MAX_BYTES as ASSETS_PAGE_MAX_BYTES }
