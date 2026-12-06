import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { cp, mkdir, open, opendir, readdir, readFile, rename, rm, stat, writeFile, type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'

import type { ApiConfig } from './config.js'
import type { Db, PageRow, PageShareRow } from './db.js'
import type { Paths } from './paths.js'
import { copyTreeSafe, StorageError, openBeneath, openRoot } from '@atelier/storage'
import { parsePageManifest } from './pages/manifest.js'

const MAX_PUBLIC_BYTES = 32 * 1024 * 1024
const PAGE_SOFT_DAYS = 30

/** Strips leading slashes and rejects any path that could escape public/. */
export function normalizePublicFile(raw: string | undefined): string {
  let file = (raw ?? 'index.html').trim()
  // A stripped prefix can expose another slash or space ("workspace/ /x").
  for (;;) {
    const next = file.replace(/^\/+/, '').replace(/^workspace\//, '').replace(/^public\//, '').trim()
    if (next === file) break
    file = next
  }
  if (file === '') return 'index.html'
  if (!/^[\w.@+()（） \u4e00-\u9fff-]+(\/[\w.@+()（） \u4e00-\u9fff-]+)*$/.test(file) || file.split('/').includes('..')) {
    throw new Error(`invalid public path "${raw}"`)
  }
  return file
}

export interface PublishResult {
  page: PageRow
  version: number
}

const titleOf = (html: string): string => {
  const raw = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? ''
  const text = raw.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()
  return text.slice(0, 80) || '未命名网页'
}

/**
 * Publishes a task's public/ tree as an immutable page version and mints the
 * path grants the gate checks. Pages are keyed by an unguessable id; the task
 * only links to one.
 */
export class PreviewPublisher {
  readonly #config: ApiConfig
  readonly #paths: Paths
  readonly #db: Db
  #mapLock: Promise<void> = Promise.resolve()

  constructor(config: ApiConfig, paths: Paths, db: Db) {
    this.#config = config
    this.#paths = paths
    this.#db = db
  }

  #dir(pageId: string, version: number): string {
    return path.join(this.#config.artifactsDir, 'pages', pageId, `v${version}`)
  }

  /**
   * The grant names the page/token, viewer and expiry and travels in the path,
   * so relative subresources carry it without a cookie. `network` are the
   * origins the page declared and the viewer allowed; the gate puts them in
   * connect-src. The caller has already checked access.
   */
  #url(prefix: 'p' | 's', key: string, file: string, user: string, originOverride?: string, network: string[] = []): { url: string; expiresAt: number } {
    const origin = new URL(originOverride ?? this.#config.previewPublicOrigin)
    const expiresAt = Date.now() + this.#config.previewTtlSeconds * 1000
    const exp = Math.floor(expiresAt / 1000)
    const encoded = network.length > 0 ? Buffer.from(JSON.stringify(network), 'utf8').toString('base64url') : ''
    const mac = createHmac('sha256', this.#config.previewSecret)
      .update(`grant\n${key}\n${user}\n${exp}\n${encoded}`)
      .digest('base64url')
    const grant = `${exp}.${mac}.${user}${encoded ? `.${encoded}` : ''}`
    return { url: `${origin.origin}/${prefix}/${key}/${grant}/${file}`, expiresAt }
  }

  pageUrl(pageId: string, file: string, user: string, originOverride?: string, network: string[] = []): { url: string; expiresAt: number } {
    return this.#url('p', pageId, file, user, originOverride, network)
  }

  shareUrl(token: string, file: string, user: string, originOverride?: string, network: string[] = []): { url: string; expiresAt: number } {
    return this.#url('s', token, file, user, originOverride, network)
  }

  /**
   * A missing map is a fresh install; anything else that keeps us from reading
   * it must fail instead of silently overwriting every page link with one entry.
   */
  async #readMap(): Promise<Record<string, { upstream: string }>> {
    let raw: string
    try {
      raw = await readFile(this.#config.previewMapPath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
      throw new Error(`预览映射读不出来（${this.#config.previewMapPath}）：${error instanceof Error ? error.message : String(error)}`)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch (error) {
      throw new Error(`预览映射不是有效 JSON（${this.#config.previewMapPath}）：${error instanceof Error ? error.message : String(error)}`)
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`预览映射不是对象（${this.#config.previewMapPath}）`)
    }
    return parsed as Record<string, { upstream: string }>
  }

  async #withMap(change: (entries: Record<string, { upstream: string }>) => void): Promise<void> {
    const next = this.#mapLock.then(async () => {
      const entries = await this.#readMap()
      change(entries)
      await mkdir(path.dirname(this.#config.previewMapPath), { recursive: true })
      const temp = `${this.#config.previewMapPath}.${process.pid}.tmp`
      await writeFile(temp, JSON.stringify(entries), 'utf8')
      await rename(temp, this.#config.previewMapPath)
    })
    this.#mapLock = next.catch(() => undefined)
    return next
  }

  #point(entries: Record<string, { upstream: string }>, pageId: string): void {
    entries[pageId] = { upstream: `archive:${this.#dir(pageId, this.#db.page(pageId)!.current_version)}` }
    for (const share of this.#db.sharesFor(pageId)) {
      if (share.revoked_at === null) entries[share.token] = entries[pageId]!
    }
  }

  readonly #locks = new Map<string, Promise<unknown>>()

  /** Appends a version for the task's page (created on first publish). */
  async publish(userId: string, taskId: string): Promise<PublishResult> {
    const previous = this.#locks.get(taskId) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(() => this.#publish(userId, taskId))
    this.#locks.set(taskId, next)
    try {
      return await next
    } finally {
      if (this.#locks.get(taskId) === next) this.#locks.delete(taskId)
    }
  }

  async #publish(userId: string, taskId: string): Promise<PublishResult> {
    const task = this.#db.task(taskId)
    if (!task) throw new StorageError('not_found', 'task not found', 404)
    let page = this.#db.pageByTask(taskId)
    if (!page) {
      const now = Date.now()
      page = {
        id: randomBytes(16).toString('hex'),
        owner_id: userId,
        task_id: taskId,
        title: task.title.trim().slice(0, 80) || '未命名网页',
        current_version: 0,
        created_at: now,
        updated_at: now,
        deleted_at: null,
      }
      this.#db.insertPage(page)
    }
    const version = page.current_version + 1
    const destination = this.#dir(page.id, version)
    const temp = `${destination}.tmp-${randomUUID()}`
    await mkdir(path.dirname(destination), { recursive: true })
    await rm(temp, { recursive: true, force: true })
    await mkdir(temp, { recursive: true, mode: 0o755 })
    const taskRoot = await openRoot(this.#paths.task(userId, taskId))
    let root: FileHandle
    try {
      root = await openBeneath(taskRoot.dir, 'public', constants.O_RDONLY | constants.O_DIRECTORY)
    } finally {
      await taskRoot.dir.close().catch(() => undefined)
    }
    let bytes = 0
    const copyDir = async (dir: FileHandle, to: string): Promise<void> => {
      const listing = await opendir(`/proc/self/fd/${dir.fd}`)
      try {
        for await (const entry of listing) {
          const source = await openBeneath(dir, entry.name, constants.O_RDONLY | constants.O_NONBLOCK).catch(() => null)
          if (!source) continue
          const info = await source.stat()
          const target = path.join(to, entry.name)
          if (info.isDirectory()) {
            await mkdir(target, { mode: 0o755 })
            await copyDir(source, target)
            await source.close().catch(() => undefined)
          } else if (info.isFile()) {
            bytes += info.size
            if (bytes > MAX_PUBLIC_BYTES) throw new StorageError('conflict', `public/ 超过 ${MAX_PUBLIC_BYTES / 1024 / 1024} MB，删一些再发布`, 413)
            const out = await open(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o644)
            try {
              await pipeline(source.createReadStream(), out.createWriteStream())
            } finally {
              await out.close().catch(() => undefined)
            }
          } else {
            await source.close().catch(() => undefined)
          }
        }
      } finally {
        await dir.close().catch(() => undefined)
      }
    }
    try {
      await copyDir(root, temp)
    } catch (error) {
      await rm(temp, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
    const index = await readFile(path.join(temp, 'index.html'), 'utf8').catch(() => '')
    if (index !== '') this.#db.updatePage(page.id, { title: titleOf(index) })
    const rawManifest = await readFile(path.join(temp, 'zing.page.json'), 'utf8').catch(() => null)
    let manifest: string | null = null
    if (rawManifest !== null) {
      const parsed = parsePageManifest(rawManifest)
      if (!parsed.ok) {
        await rm(temp, { recursive: true, force: true }).catch(() => undefined)
        throw new StorageError('invalid_input', `public/zing.page.json 写错了：${parsed.error}`, 400)
      }
      manifest = JSON.stringify(parsed.manifest)
    }
    await rename(temp, destination)
    try {
      this.#db.appendPageVersion({ page_id: page.id, version, created_at: Date.now(), bytes, manifest_json: manifest }, version)
    } catch (error) {
      await rm(destination, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
    await this.#withMap((entries) => this.#point(entries, page.id))
    return { page: this.#db.page(page.id)!, version }
  }

  /** Copies an old version to a new latest one; versions themselves never change. */
  async restore(page: PageRow, version: number): Promise<PublishResult> {
    const source = this.#dir(page.id, version)
    const next = page.current_version + 1
    const destination = this.#dir(page.id, next)
    await mkdir(path.dirname(destination), { recursive: true })
    await rm(destination, { recursive: true, force: true })
    await cp(source, destination, { recursive: true, errorOnExist: true, force: false }) // 两端都是 API 自己的版本目录，safe
    let bytes = 0
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const target = path.join(dir, entry.name)
        if (entry.isDirectory()) await walk(target)
        else if (entry.isFile()) bytes += (await stat(target)).size
      }
    }
    await walk(destination)
    const previous = this.#db.pageVersion(page.id, version)
    try {
      this.#db.appendPageVersion({ page_id: page.id, version: next, created_at: Date.now(), bytes, manifest_json: previous?.manifest_json ?? null }, next)
    } catch (error) {
      await rm(destination, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
    await this.#withMap((entries) => this.#point(entries, page.id))
    return { page: this.#db.page(page.id)!, version: next }
  }

  #candidateDir(buildId: string, submissionId: string): string {
    return path.join(this.#config.artifactsDir, 'cobuild', buildId, submissionId)
  }

  /** Publish an immutable candidate tree without making it the live page. */
  async candidate(userId: string, buildId: string, submissionId: string, source: string, maxBytes: number): Promise<{ key: string; url: string }> {
    const destination = this.#candidateDir(buildId, submissionId)
    const temp = `${destination}.tmp-${randomUUID()}`
    await rm(temp, { recursive: true, force: true })
    await mkdir(path.dirname(destination), { recursive: true })
    await copyTreeSafe(source, temp, { dirMode: 0o755, fileMode: 0o644 })
    let bytes = 0
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const target = path.join(dir, entry.name)
        if (entry.isDirectory()) await walk(target)
        else if (entry.isFile()) {
          bytes += (await stat(target)).size
          if (bytes > maxBytes) throw new StorageError('conflict', '候选网页太大', 413)
        }
      }
    }
    await walk(temp)
    await rm(destination, { recursive: true, force: true })
    await rename(temp, destination)
    const key = `c-${submissionId.slice(0, 48).replace(/[^a-z0-9_-]/gi, '')}`
    await this.#withMap((entries) => {
      entries[key] = { upstream: `archive:${destination}` }
    })
    return { key, url: this.candidateUrl(key, 'index.html', userId) }
  }

  candidateUrl(key: string, file: string, user: string, origin?: string): string {
    return this.#url('p', key, normalizePublicFile(file), user, origin).url
  }

  async dropCandidate(key: string): Promise<void> {
    await this.#withMap((entries) => {
      delete entries[key]
    })
  }

  async share(page: PageRow, createdBy: string): Promise<PageShareRow> {
    const token = randomBytes(16).toString('hex')
    const row: PageShareRow = { token, page_id: page.id, created_by: createdBy, created_at: Date.now(), revoked_at: null }
    this.#db.insertPageShare(row)
    await this.#withMap((entries) => {
      entries[token] = { upstream: `archive:${this.#dir(page.id, page.current_version)}` }
    })
    return row
  }

  async revokeShare(token: string): Promise<void> {
    this.#db.revokePageShare(token, Date.now())
    await this.#withMap((entries) => {
      delete entries[token]
    })
  }

  /** Drops the map entries of a page (soft delete, or task deletion). */
  async forget(page: PageRow): Promise<void> {
    await this.#withMap((entries) => {
      delete entries[page.id]
      for (const share of this.#db.sharesFor(page.id)) delete entries[share.token]
    })
  }

  /** Removes pages soft-deleted for 30 days and their trees. */
  async sweep(now = Date.now()): Promise<number> {
    const ids = this.#db.expiredPages(now - PAGE_SOFT_DAYS * 86_400_000)
    for (const id of ids) {
      const page = this.#db.page(id)
      if (page) await this.forget(page)
      await rm(path.join(this.#config.artifactsDir, 'pages', id), { recursive: true, force: true }).catch(() => undefined)
      this.#db.deletePagePermanently(id)
    }
    return ids.length
  }

  /** Task deletion keeps the page row; only its map keys go. */
  async revoke(taskId: string): Promise<void> {
    const page = this.#db.pageByTask(taskId)
    if (page) await this.forget(page)
  }
}

export { MAX_PUBLIC_BYTES, PAGE_SOFT_DAYS }
