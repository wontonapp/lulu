import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, open, opendir, readdir, readFile, rename, rm, stat, writeFile, type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'

import type { ApiConfig } from './config.js'
import type { Db, PageShareRow } from './db.js'
import type { Paths } from './paths.js'
import { copyTreeSafe, StorageError, openBeneath, openRoot } from '@atelier/storage'
import { parsePageManifest } from './pages/manifest.js'
import type { PageRow } from './pages/schema.js'

const MAX_PUBLIC_BYTES = 32 * 1024 * 1024
const PAGE_SOFT_DAYS = 30

/**
 * This only caps one round's own publish → self-check → publish loop, not file
 * writes or the user's next request (a new round). Five leaves room for real
 * fixes while stopping a self-check loop from burning quota; round coalescing
 * already keeps all five as one version.
 */
export const MAX_ROUND_PUBLISHES = 5
export const PUBLISH_LIMIT_MESSAGE = '本轮自检已发布 5 次，请把当前版本交给主人，并说清还剩哪些问题'

async function hashInto(dir: string, hash: ReturnType<typeof createHash>): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true })
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    const target = path.join(dir, entry.name)
    hash.update(`${entry.name}\0`)
    if (entry.isDirectory()) await hashInto(target, hash)
    else if (entry.isFile()) hash.update(await readFile(target))
  }
}

async function hashTree(dir: string): Promise<string> {
  const hash = createHash('sha256')
  await hashInto(dir, hash)
  return hash.digest('hex')
}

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
  deduped?: boolean
}

interface StagedPublic {
  temp: string
  bytes: number
  title: string | undefined
  manifest: string | null
  contentHash: string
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

  constructor(config: ApiConfig, paths: Paths, db: Db, readonly onPublish?: () => void) {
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
  #url(prefix: 'p' | 's', key: string, file: string, user: string, originOverride?: string, network: string[] = [], ttlSeconds = this.#config.previewTtlSeconds): { url: string; expiresAt: number } {
    const origin = new URL(originOverride ?? this.#config.previewPublicOrigin)
    const expiresAt = Date.now() + ttlSeconds * 1000
    const exp = Math.floor(expiresAt / 1000)
    const encoded = network.length > 0 ? Buffer.from(JSON.stringify(network), 'utf8').toString('base64url') : ''
    const mac = createHmac('sha256', this.#config.previewSecret)
      .update(`grant\n${key}\n${user}\n${exp}\n${encoded}`)
      .digest('base64url')
    const grant = `${exp}.${mac}.${user}${encoded ? `.${encoded}` : ''}`
    return { url: `${origin.origin}/${prefix}/${key}/${grant}/${file}`, expiresAt }
  }

  pageUrl(pageId: string, file: string, user: string, originOverride?: string, network: string[] = [], ttlSeconds?: number): { url: string; expiresAt: number } {
    return this.#url('p', pageId, file, user, originOverride, network, ttlSeconds)
  }

  shareUrl(token: string, file: string, user: string, originOverride?: string, network: string[] = []): { url: string; expiresAt: number } {
    return this.#url('s', token, file, user, originOverride, network)
  }
  /**
   * A key for one older version, so its signed links keep serving that version
   * while the page moves on. The key joins pageId and version; page ids are hex.
   */
  /** A key for an immutable snapshot tree outside the page store. */
  async dropSnapshots(keys: string[]): Promise<void> {
    if (keys.length === 0) return
    await this.#withMap((entries) => { for (const key of keys) delete entries[key] })
  }

  async snapshotKey(key: string, dir: string): Promise<string> {
    await this.#withMap((entries) => { entries[key] = { upstream: `archive:${dir}` } })
    return key
  }

  async versionKey(pageId: string, version: number): Promise<string> {
    const key = `${pageId}v${version}`
    await this.#withMap((entries) => {
      entries[key] = { upstream: `archive:${this.#dir(pageId, version)}` }
    })
    return key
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

  async #serialize<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.#locks.get(key) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(task)
    this.#locks.set(key, next)
    try {
      return await next
    } finally {
      if (this.#locks.get(key) === next) this.#locks.delete(key)
    }
  }

  async publishNew(userId: string, taskId: string, roundId?: string): Promise<PublishResult> {
    this.#runningRound(roundId)
    const staged = await this.#stagePublic(userId, taskId)
    try {
      const published = await this.#serialize(`task:${taskId}`, async () => {
        const same = this.#db.pageByLatestHash(taskId, staged.contentHash)
        if (same) return { page: same, version: same.current_version, reused: true }
        const page = await this.#createPage(userId, taskId)
        try {
          const result = await this.#publishStaged(userId, taskId, page.id, roundId, staged)
          return { ...result, reused: false }
        } catch (error) {
          this.#dropShell(page.id)
          throw error
        }
      })
      if (published.reused) await this.#withMap((entries) => this.#point(entries, published.page.id))
      if (published.version === 0) {
        this.#dropShell(published.page.id)
        throw new StorageError('conflict', '这一轮已经结束，等下一轮再新建网页', 409)
      }
      this.onPublish?.()
      return { page: published.page, version: published.version, deduped: published.reused }
    } finally {
      await rm(staged.temp, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  #dropShell(pageId: string): void {
    if (this.#db.page(pageId)?.current_version === 0) this.#db.deletePagePermanently(pageId)
  }

  #runningRound(roundId?: string): void {
    const round = roundId ? this.#db.round(roundId) : undefined
    if (round && round.status !== 'running') throw new StorageError('conflict', '这一轮已经结束，等下一轮再新建网页', 409)
  }

  /** Without a page id this keeps the old first-page-of-task behavior. */
  async publish(userId: string, taskId: string, pageId?: string, roundId?: string): Promise<PublishResult> {
    const page = pageId
      ? await this.#serialize(`task:${taskId}`, () => this.#taskPage(taskId, pageId))
      : await this.#serialize(`task:${taskId}`, () => this.#ensurePage(userId, taskId))
    const result = await this.#serialize(`page:${page.id}`, () => this.#publish(userId, taskId, page.id, roundId))
    this.onPublish?.()
    return result
  }

  async #taskPage(taskId: string, pageId: string): Promise<PageRow> {
    const page = this.#db.page(pageId)
    if (!page || page.deleted_at !== null || page.task_id !== taskId) throw new StorageError('not_found', 'page not found', 404)
    return page
  }

  async #createPage(userId: string, taskId: string): Promise<PageRow> {
    const task = this.#db.task(taskId)
    if (!task) throw new StorageError('not_found', 'task not found', 404)
    const now = Date.now()
    const page: PageRow = {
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
    return page
  }

  async #ensurePage(userId: string, taskId: string): Promise<PageRow> {
    const task = this.#db.task(taskId)
    if (!task) throw new StorageError('not_found', 'task not found', 404)
    const existing = this.#db.pageByTask(taskId)
    if (existing) return existing
    const now = Date.now()
    const page: PageRow = {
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
    return page
  }

  async #stagePublic(userId: string, taskId: string): Promise<StagedPublic> {
    const temp = path.join(this.#config.artifactsDir, 'pages', `stage-${randomUUID()}`)
    await mkdir(path.dirname(temp), { recursive: true })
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
    const title = index !== '' ? titleOf(index) : undefined
    const rawManifest = await readFile(path.join(temp, '.artifact.json'), 'utf8').catch(() => null)
    let manifest: string | null = null
    if (rawManifest !== null) {
      const parsed = parsePageManifest(rawManifest)
      if (!parsed.ok) {
        await rm(temp, { recursive: true, force: true }).catch(() => undefined)
        throw new StorageError('invalid_input', `public/.artifact.json 写错了：${parsed.error}`, 400)
      }
      manifest = JSON.stringify(parsed.manifest)
    }
    return { temp, bytes, title, manifest, contentHash: await hashTree(temp) }
  }

  async #publish(userId: string, taskId: string, pageId: string, roundId?: string): Promise<PublishResult> {
    const staged = await this.#stagePublic(userId, taskId)
    try {
      return await this.#publishStaged(userId, taskId, pageId, roundId, staged)
    } catch (error) {
      await rm(staged.temp, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
  }

  async #publishStaged(userId: string, taskId: string, pageId: string, roundId: string | undefined, staged: StagedPublic): Promise<PublishResult> {
    const { temp, bytes, title, manifest, contentHash } = staged
    const page = this.#db.page(pageId)!
    let version = page.current_version + 1
    let destination = this.#dir(page.id, version)
    const current = this.#db.pageVersion(page.id, page.current_version)
    if (current?.content_hash === contentHash) {
      await rm(temp, { recursive: true, force: true })
      await this.#withMap((entries) => this.#point(entries, page.id))
      return { page, version: current.version, deduped: true }
    }
    const existing = roundId ? this.#db.pageVersionByRound(page.id, roundId) : undefined
    const round = roundId ? this.#db.round(roundId) : undefined
    if (existing?.status === 'final' || (round && round.status !== 'running')) {
      await rm(temp, { recursive: true, force: true })
      const version = existing?.version ?? page.current_version
      console.info(JSON.stringify({ event: 'preview_publish_sealed', taskId, pageId: page.id, roundId, version }))
      return { page, version, deduped: true }
    }
    let attempts = 0
    if (existing) {
      version = existing.version
      destination = this.#dir(page.id, version)
      if ((existing.attempts ?? 0) >= MAX_ROUND_PUBLISHES) {
        await rm(temp, { recursive: true, force: true })
        throw new StorageError('publish_limit', PUBLISH_LIMIT_MESSAGE, 409)
      }
      attempts = (existing.attempts ?? 0) + 1
    } else {
      if (current?.status === 'draft' && current.round_id) this.#db.finalizePageVersions(current.round_id)
      attempts = roundId ? 1 : 0
    }
    await rm(destination, { recursive: true, force: true }).catch(() => undefined)
    await mkdir(path.dirname(destination), { recursive: true })
    await rename(temp, destination)
    const row = {
      page_id: page.id,
      version,
      created_at: Date.now(),
      bytes,
      manifest_json: manifest,
      round_id: roundId ?? null,
      kind: roundId ? 'round' as const : 'manual' as const,
      status: roundId && !existing ? 'draft' as const : existing?.status ?? 'final' as const,
      content_hash: contentHash,
      attempts,
      restored_from: null,
    }
    try {
      if (existing) {
        if (version === page.current_version) this.#db.updateCurrentPageVersion(row, title)
        else this.#db.updatePageVersion(row)
      } else {
        this.#db.appendPageVersion(row, version, page.current_version, title)
      }
    } catch (error) {
      await rm(destination, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
    await this.#withMap((entries) => this.#point(entries, page.id))
    return { page: this.#db.page(page.id)!, version }
  }

  /**
   * The page publishes itself: one HTML document becomes the next version while
   * the open view is still at `expected`. Other versions' files stay behind.
   */
  publishHtml(page: PageRow, html: string, expected: number): Promise<PublishResult> {
    return this.#serialize(`page:${page.id}`, () => this.#publishHtml(page, html, expected))
  }

  async #publishHtml(page: PageRow, html: string, expected: number): Promise<PublishResult> {
    page = this.#db.page(page.id) ?? page
    if (page.current_version !== expected) throw new StorageError('conflict', `页面已经到第 ${page.current_version} 版，刷新后再发布`, 409)
    if (!html.trimStart().toLowerCase().startsWith('<!doctype html>')) throw new StorageError('invalid_content', '网页要以 <!doctype html> 开头', 400)
    const version = page.current_version + 1
    const destination = this.#dir(page.id, version)
    const temp = `${destination}.tmp-${randomUUID()}`
    await rm(temp, { recursive: true, force: true })
    await mkdir(temp, { recursive: true, mode: 0o755 })
    const body = Buffer.from(html, 'utf8')
    if (body.length > MAX_PUBLIC_BYTES) {
      await rm(temp, { recursive: true, force: true }).catch(() => undefined)
      throw new StorageError('too_large', `网页超过 ${MAX_PUBLIC_BYTES / 1024 / 1024} MB，删一些再发布`, 413)
    }
    // `publish(html)` replaces index.html; every other file of this version stays.
    const source = this.#dir(page.id, page.current_version)
    if (await stat(source).then((info) => info.isDirectory(), () => false)) {
      await copyTreeSafe(source, temp, { dirMode: 0o755, fileMode: 0o644 })
    }
    await writeFile(path.join(temp, 'index.html'), body, { mode: 0o644 })
    let bytes = 0
    const count = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const target = path.join(dir, entry.name)
        if (entry.isDirectory()) await count(target)
        else if (entry.isFile()) bytes += (await stat(target)).size
      }
    }
    await count(temp)
    const contentHash = await hashTree(temp)
    const current = this.#db.pageVersion(page.id, page.current_version)
    if (current?.content_hash === contentHash) {
      await rm(temp, { recursive: true, force: true })
      return { page, version: current.version }
    }
    if (current?.status === 'draft' && current.round_id) this.#db.finalizePageVersions(current.round_id)
    const previous = current
    await rename(temp, destination)
    try {
      this.#db.appendPageVersion({ page_id: page.id, version, created_at: Date.now(), bytes, manifest_json: previous?.manifest_json ?? null, round_id: null, kind: 'manual', status: 'final', content_hash: contentHash, attempts: 0, restored_from: null }, version, page.current_version, titleOf(html))
    } catch (error) {
      await rm(destination, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
    await this.#withMap((entries) => this.#point(entries, page.id))
    this.onPublish?.()
    return { page: this.#db.page(page.id)!, version }
  }

  restore(page: PageRow, version: number): Promise<PublishResult> {
    return this.#serialize(`page:${page.id}`, () => this.#restore(page, version))
  }

  async #restore(page: PageRow, version: number): Promise<PublishResult> {
    page = this.#db.page(page.id) ?? page
    const source = this.#dir(page.id, version)
    const next = page.current_version + 1
    const destination = this.#dir(page.id, next)
    const temp = `${destination}.tmp-${randomUUID()}`
    await mkdir(path.dirname(destination), { recursive: true })
    await rm(temp, { recursive: true, force: true })
    await copyTreeSafe(source, temp, { dirMode: 0o755, fileMode: 0o644 })
    await rename(temp, destination)
    let bytes = 0
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const target = path.join(dir, entry.name)
        if (entry.isDirectory()) await walk(target)
        else if (entry.isFile()) bytes += (await stat(target)).size
      }
    }
    await walk(destination)
    const contentHash = await hashTree(destination)
    const current = this.#db.pageVersion(page.id, page.current_version)
    if (current?.content_hash === contentHash) {
      await rm(destination, { recursive: true, force: true })
      return { page, version: current.version }
    }
    if (current?.status === 'draft' && current.round_id) this.#db.finalizePageVersions(current.round_id)
    const previous = this.#db.pageVersion(page.id, version)
    try {
      this.#db.appendPageVersion({ page_id: page.id, version: next, created_at: Date.now(), bytes, manifest_json: previous?.manifest_json ?? null, round_id: null, kind: 'restore', status: 'final', content_hash: contentHash, attempts: 0, restored_from: version }, next, page.current_version)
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

  async forget(page: PageRow): Promise<void> {
    await this.#withMap((entries) => {
      delete entries[page.id]
      for (const share of this.#db.sharesFor(page.id)) delete entries[share.token]
      for (const key of Object.keys(entries)) if (key.startsWith(`${page.id}v`)) delete entries[key]
    })
  }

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

  async revoke(taskId: string): Promise<void> {
    const page = this.#db.pageByTask(taskId)
    if (page) await this.forget(page)
  }
}

export { MAX_PUBLIC_BYTES, PAGE_SOFT_DAYS }
