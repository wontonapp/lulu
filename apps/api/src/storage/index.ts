import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { chmod, lstat, mkdir, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import type { Readable } from 'node:stream'
import { promisify } from 'node:util'
import path from 'node:path'
import { openBeneath, openRoot, relativeInside } from '@atelier/storage'

import { convertOfficeFile, withOffice } from '../office-client.js'
import { DueTimer } from '../due-timer.js'

import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'

import {
  HIDDEN_DIRS,
  Quota,
  Storage,
  StorageError,
  cleanRel,
  listDir,
  listDeliverables,
  listTrash,
  listVersions,
  mimeOf,
  mintShare,
  previewKind,
  publishDeliverables,
  purgeTrash,
  renameEntry,
  restoreTrash,
  restoreVersion,
  safeFilename,
  searchFiles,
  snapshotTask,
  trashEntry,
  verifyShare,
  writeFileAtomic,
  writeTextFile,
  zipStream,
  type SortKey,
} from '@atelier/storage'

export interface StoragePluginOptions {
  storage: Storage
  shareSecret: string
  /** Signed-in user id, or null. A1 replaces the default with real accounts. */
  resolveUserId?: (request: FastifyRequest) => Promise<string | null> | string | null
  /** True for admins; defaults to comparing the presented key with adminKey. */
  isAdmin?: (request: FastifyRequest) => Promise<boolean> | boolean
  adminKey?: string
  /** Task owner; defaults to the storage index. */
  /** Task owner; defaults to the storage index. */
  ownerOf?: (taskId: string) => Promise<string | null>
  /** Project member read access (task may not be theirs). */
  canReadTask?: (taskId: string, userId: string) => Promise<boolean> | boolean
  /** Owner, ops or project editor. */
  canWriteTask?: (taskId: string, userId: string) => Promise<boolean> | boolean
  /** Deliverable by its database id, for `/deliverables/:id/download`. */
  deliverableById?: (id: string) => { taskId: string; file: string; name: string; mime: string } | null
  /** True when the task has a live share link (read access for colleagues). */
  isShared?: (taskId: string) => boolean
  /** Task id behind a still-valid share token, if any. */
  shareTask?: (token: string) => string | null
  /** Per-user quota; defaults to the configured flat limit. */
  quotaFor?: (userId: string) => Promise<number>
  listUsers?: () => Promise<{ id: string }[]>
  /** Bridges file changes into the task SSE. */
  publishFileChanged?: (change: { taskId: string; path: string; action: 'created' | 'written' | 'deleted' | 'renamed'; from?: string }) => void
  /** Decodes formats browsers cannot show (HEIC) to JPEG. */
  convertImage?: (file: string) => Promise<Buffer | undefined>
  /** sandboxd loopback URL/key for the isolated office converter. */
  execUrl?: string
  execKey?: string
  /** Where the office preview cache lives. */
  cacheDir?: string
}

type Params = { taskId: string }
type Listing = { path?: string; cursor?: string; limit?: string; sort?: string; direction?: string; hidden?: string; token?: string }
type ContentQuery = { path?: string; download?: string; token?: string }

const MAX_UPLOAD_BYTES = Number(process.env.STORAGE_MAX_UPLOAD_BYTES ?? 512 * 1024 * 1024)
const SORT_KEYS = ['name', 'mtime', 'size'] as const

function fail(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof StorageError) {
    const code = error.code === 'escape' ? 'invalid_input' : error.code
    return reply.code(error.status).send({ error: { code, message: error.message } })
  }
  const failure = error as NodeJS.ErrnoException
  if (failure.code === 'ENOENT') return reply.code(404).send({ error: { code: 'not_found', message: 'not found' } })
  if (failure.code === 'ELOOP' || failure.code === 'ENOTDIR' || failure.code === 'ESAFEPATH') return reply.code(400).send({ error: { code: 'invalid_input', message: 'path crosses a symlink or is not a directory' } })
  if (failure.code === 'EEXIST') return reply.code(409).send({ error: { code: 'conflict', message: 'already exists' } })
  throw error
}

function contentDisposition(kind: 'inline' | 'attachment', name: string): string {
  const ascii = name.replace(/[^\w.-]+/g, '_')
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

function headerKey(request: FastifyRequest): string | undefined {
  const header = request.headers['x-api-key']
  if (typeof header === 'string') return header
  const authorization = request.headers.authorization
  if (typeof authorization === 'string' && /^bearer\s+/i.test(authorization)) {
    return authorization.replace(/^bearer\s+/i, '').trim()
  }
  const cookies = request.headers.cookie ?? ''
  return /(?:^|;\s*)(?:atelier|cellar)_key=([^;]+)/.exec(cookies)?.[1]
}

const capture = promisify(execFile)

type OfficeTarget = { url: string; key: string }


export const storageRoutes: FastifyPluginAsync<StoragePluginOptions> = async (app, options) => {
  const storage = options.storage
  const settings = storage.settings
  const cacheDir = options.cacheDir ?? path.join(storage.root, '.cache', 'office')
  const office: OfficeTarget = {
    url: (options.execUrl ?? 'http://127.0.0.1:3022').replace(/\/+$/, ''),
    key: options.execKey ?? '',
  }

  const userIdOf = async (request: FastifyRequest): Promise<string | null> => {
    if (options.resolveUserId) return options.resolveUserId(request)
    return request.user?.id ?? request.sessionUser ?? null
  }

  const adminOf = async (request: FastifyRequest): Promise<boolean> => {
    if (options.isAdmin) return options.isAdmin(request)
    if (request.user) return request.user.role === 'admin'
    if (!options.adminKey) return false
    return headerKey(request) === options.adminKey
  }

  const quota = new Quota({
    limit: (userId) => (options.quotaFor ? options.quotaFor(userId) : Promise.resolve(settings.userQuotaBytes)),
    scan: (userId) => [storage.home(userId), storage.tasksRoot(userId), path.join(storage.metaRoot(), 'versions', userId), path.join(storage.metaRoot(), 'trash', userId), path.join(storage.metaRoot(), 'schedules', userId)],
  })

  const owner = async (taskId: string): Promise<string | null> =>
    options.ownerOf ? options.ownerOf(taskId) : storage.ownerOf(taskId)

  /** Resolves the task for the caller or answers 404 without leaking existence. */
  const taskFor = async (request: FastifyRequest, taskId: string, mode: 'read' | 'write' = 'read') => {
    const userId = await userIdOf(request)
    const ownerId = await owner(taskId)
    if (!userId || !ownerId) throw new StorageError('not_found', 'task not found')
    const mine = ownerId === userId
    const allowed = mode === 'write'
      ? mine || (await options.canWriteTask?.(taskId, userId)) === true
      : mine || (await options.canReadTask?.(taskId, userId)) === true
    if (!allowed) throw new StorageError('not_found', 'task not found')
    // A task can predate a storage deploy or be created through the agent tool
    // path; createTask is idempotent and fills in the hidden folders.
    const dir = await storage.createTask(ownerId, taskId)
    return { userId: ownerId, dir, versionsRoot: storage.versions(ownerId, taskId), trashDir: storage.trash(ownerId, taskId) }
  }

  /** `:n` must be digits and the version dir a real directory inside versionsRoot. */
  const versionBase = async (versionsRoot: string, raw: string): Promise<string> => {
    if (!/^\d{1,9}$/.test(raw)) throw new StorageError('invalid_input', 'bad version number')
    const base = path.join(versionsRoot, raw)
    const info = await lstat(base).catch(() => null)
    if (!info?.isDirectory()) throw new StorageError('not_found', 'version not found')
    const rootReal = await realpath(versionsRoot)
    const real = await realpath(base)
    if (real !== rootReal && !real.startsWith(rootReal + path.sep)) throw new StorageError('not_found', 'version not found')
    return base
  }

  const changed = (taskId: string, rel: string, action: 'created' | 'written' | 'deleted' | 'renamed', from?: string): void => {
    options.publishFileChanged?.({ taskId, path: rel, action, ...(from === undefined ? {} : { from }) })
  }

  /** Streams one verified file; callers pass an API-owned base for cached files too. */
  const safeStream = async (base: string, target: string): Promise<Readable> => {
    const root = await openRoot(base)
    try {
      const inner = relativeInside(root.real, target)
      if (inner === null) throw new StorageError('escape', 'file escapes base')
      const handle = await openBeneath(root.dir, inner, constants.O_RDONLY | constants.O_NONBLOCK)
      return handle.createReadStream()
    } finally {
      await root.dir.close().catch(() => undefined)
    }
  }

  /** Text inline, images/PDF/Office streamed, everything else a descriptor. */
/** Page image for the in-browser reader; phone browsers cannot show PDFs inline. */
async function renderPreviewPage(source: string, cacheDir: string, kind: 'office' | 'pdf', page: number, office: OfficeTarget): Promise<{ file: string; page: number; pages: number }> {
  const info = await stat(source)
  const key = createHash('sha1').update(source).digest('base64url').slice(0, 16)
  const base = path.join(cacheDir, `page-${key}-${info.size}-${Math.round(info.mtimeMs)}`)
  const pdf = kind === 'office' ? await withOffice(async () => {
    const bytes = await convertOfficeFile(office.url, office.key, source, 'pdf')
    const target = path.join(cacheDir, `page-${key}-${info.size}-${Math.round(info.mtimeMs)}.pdf`)
    await mkdir(cacheDir, { recursive: true })
    await writeFile(target, bytes)
    return target
  }) : source
  const { stdout } = await capture('pdfinfo', [pdf], { timeout: 30_000 }).catch((error: { stderr?: string }) => {
    if (/password|encrypted/i.test(error.stderr ?? '')) {
      throw new StorageError('invalid_input', '这个 PDF 加了密码，打不开；请重新导出一份不带密码的 PDF，或直接拍照。', 422)
    }
    throw error
  })
  const pages = Number(/^Pages:\s+(\d+)$/m.exec(stdout)?.[1] ?? 0)
  if (!pages) throw new StorageError('invalid_input', 'preview could not be rendered', 422)
  const n = Math.min(Math.max(1, Math.trunc(page) || 1), pages)
  const stem = `${base}-${n}`
  const file = `${stem}.png`
  if (!(await stat(file).then(() => true, () => false))) {
    await mkdir(cacheDir, { recursive: true })
    await capture('pdftoppm', ['-f', String(n), '-l', String(n), '-r', '110', '-png', '-singlefile', pdf, stem], { timeout: 60_000 })
    await chmod(file, 0o644)
  }
  return { file, page: n, pages }
}

  /** Text inline, images/PDF/Office streamed, everything else a descriptor. */
  const serveContent = async (reply: FastifyReply, target: string, rel: string, download: boolean, downloadUrl: string) => {
    const root = await openRoot(storage.root)
    let handle: Awaited<ReturnType<typeof openBeneath>>
    try {
      const inner = relativeInside(root.real, target)
      if (inner === null) throw new StorageError('escape', 'file escapes storage')
      handle = await openBeneath(root.dir, inner, constants.O_RDONLY | constants.O_NONBLOCK)
    } finally {
      await root.dir.close().catch(() => undefined)
    }
    let streamed = false
    try {
      const info = await handle.stat()
      const name = path.basename(target)
      if (!info.isFile()) return reply.code(409).send({ error: { code: 'conflict', message: 'use archive for directories' } })
      const stream = () => {
        streamed = true
        return handle.createReadStream()
      }
      const kind = previewKind(name)
      if (!download && kind === 'text' && info.size <= 2 * 1024 * 1024) {
        const length = Math.min(info.size, 2 * 1024 * 1024)
        const buffer = Buffer.alloc(length)
        const read = await handle.read(buffer, 0, length, 0)
        return { kind, path: rel, name, mime: mimeOf(name), size: info.size, truncated: info.size > length, text: buffer.subarray(0, read.bytesRead).toString('utf8') }
      }
      if (!download && kind === 'office') {
        await handle.close()
        const pdf = await withOffice(() => convertOfficeFile(office.url, office.key, target, 'pdf'))
        return reply
          .header('content-type', 'application/pdf')
          .header('content-length', String(pdf.byteLength))
          .header('content-disposition', contentDisposition('inline', `${name}.pdf`))
          .send(pdf)
      }
      if (!download && kind === 'image') {
        if ((/\.(heic|heif)$/i.test(name) || /\.(heic|heif)$/i.test(target)) && options.convertImage) {
          await handle.close()
          const jpeg = await options.convertImage(target)
          if (jpeg) {
            return reply
              .header('content-type', 'image/jpeg')
              .header('content-length', String(jpeg.byteLength))
              .header('content-disposition', contentDisposition('inline', `${name}.jpg`))
              .send(jpeg)
          }
          throw new StorageError('invalid_input', '这张 HEIC 照片转不出来；请在手机相册里选“兼容格式”再发，或截图。', 422)

        }
        return reply
          .header('content-type', mimeOf(name))
          .header('content-length', String(info.size))
          .header('content-disposition', contentDisposition('inline', name))
          .send(stream())
      }
      if (!download && kind === 'pdf') {
        return reply
          .header('content-type', mimeOf(name))
          .header('content-length', String(info.size))
          .header('content-disposition', contentDisposition('inline', name))
          .send(stream())
      }
      if (!download) {
        return { kind: 'binary', path: rel, name, mime: mimeOf(name), size: info.size, downloadUrl }
      }
      return reply
        .header('content-type', mimeOf(name))
        .header('content-length', String(info.size))
        .header('content-disposition', contentDisposition('attachment', name))
        .send(stream())
    } finally {
      if (!streamed) await handle.close().catch(() => undefined)
    }
  }

  const requireWriter = (space: { mode: 'ro' | 'rw' }): void => {
    if (space.mode !== 'rw') throw new StorageError('forbidden', 'shared space is read-only for you')
  }

  /** One listing body for task files and shared spaces. */
  const listIn = async (base: string, query: Listing, sorted: boolean) => {
    const dir = await storage.resolve(base, query.path)
    const info = await stat(dir)
    if (!info.isDirectory()) {
      const rel = cleanRel(query.path)
      return {
        path: rel,
        entries: [{ name: path.basename(dir), path: rel, type: 'file', size: info.size, mtime: info.mtime.toISOString() }],
        nextCursor: null,
      }
    }
    const result = sorted
      ? await listDir(base, dir, {
          showHidden: query.hidden === '1',
          sort: SORT_KEYS.includes(query.sort as SortKey) ? (query.sort as SortKey) : 'name',
          direction: query.direction === 'desc' ? 'desc' : 'asc',
          ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
          ...(query.limit === undefined ? {} : { limit: Number(query.limit) }),
        })
      : await listDir(base, dir, { showHidden: true })
    return { path: query.path ?? '', ...result }
  }

  const contentIn = async (reply: FastifyReply, base: string, query: ContentQuery, downloadUrl: string) => {
    const target = await storage.resolve(base, query.path)
    const rel = cleanRel(query.path)
    return serveContent(reply, target, rel, query.download === '1', downloadUrl)
  }

  /** Streams uploads into `dirRel`; tasks reserve quota and publish file events. */
  const uploadIn = async (
    request: FastifyRequest,
    reply: FastifyReply,
    base: string,
    dirRel: string,
    hooks: { userId?: string; taskId?: string } = {},
  ) => {
    const dir = await storage.resolve(base, dirRel, { allowMissing: true })
    await mkdir(dir, { recursive: true })
    await chmod(dir, settings.dirMode).catch(() => undefined)
    const stored: { path: string; name: string; size: number }[] = []
    for await (const part of request.parts()) {
      if (part.type !== 'file') continue
      const safeName = safeFilename(part.filename)
      let target = path.join(dir, safeName)
      for (let n = 2; await stat(target).then(() => true, () => false); n += 1) {
        target = path.join(dir, safeName.replace(/(\.[^.]+)?$/, ` (${n})$1`))
      }
      let written = 0
      const { bytes } = await writeFileAtomic(base, target, part.file, settings, hooks.userId === undefined ? undefined : (delta) => {
        written += delta
        if (written > MAX_UPLOAD_BYTES) part.file.destroy(new StorageError('invalid_input', `文件超过 ${Math.floor(MAX_UPLOAD_BYTES / 1024 / 1024)} MB，压小一点再传`, 413))
      })
      if (hooks.userId !== undefined) {
        try {
          await quota.reserve(hooks.userId, bytes)
        } catch (error) {
          await rm(target, { force: true })
          throw error
        }
        quota.settle(hooks.userId, bytes)
      }
      const rel = path.relative(base, target).split(path.sep).join('/')
      if (hooks.taskId !== undefined) changed(hooks.taskId, rel, 'created')
      stored.push({ path: rel, name: safeName, size: bytes })
    }
    return reply.code(201).send({ files: stored })
  }

  const mkdirIn = async (reply: FastifyReply, base: string, raw: string | undefined) => {
    const rel = cleanRel(raw)
    if (!rel) return reply.code(400).send({ error: { code: 'invalid_input', message: 'path is required' } })
    const target = await storage.resolve(base, rel, { allowMissing: true })
    await mkdir(target, { recursive: true })
    await chmod(target, settings.dirMode).catch(() => undefined)
    return reply.code(201).send({ path: rel })
  }

  const renameIn = async (
    reply: FastifyReply,
    base: string,
    from: string | undefined,
    to: string | undefined,
    options: { overwrite?: boolean; task?: { dir: string; versionsRoot: string; id: string } } = {},
  ) => {
    const fromRel = cleanRel(from)
    const toRel = cleanRel(to)
    if (!fromRel || !toRel) return reply.code(400).send({ error: { code: 'invalid_input', message: 'from and to are required' } })
    const overwrite = options.overwrite === true
    if (overwrite && options.task) {
      await snapshotTask(options.task.dir, options.task.versionsRoot, `before-overwrite-${fromRel}`, {
        dirMode: settings.dirMode,
        fileMode: settings.fileMode,
        retention: settings.versionRetention,
      })
    }
    await renameEntry(base, path.join(base, fromRel), path.join(base, toRel), overwrite)
    if (options.task) changed(options.task.id, toRel, 'renamed', fromRel)
    return { from: fromRel, to: toRel }
  }

  // --- task files -----------------------------------------------------------

  app.get<{ Params: Params; Querystring: Listing }>('/tasks/:taskId/files', async (request, reply) => {
    try {
      const task = await taskFor(request, request.params.taskId)
      return { ...(await listIn(task.dir, request.query, true)), hidden: HIDDEN_DIRS }
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.get<{ Params: Params; Querystring: Listing }>('/tasks/:taskId/files/search', async (request, reply) => {
    try {
      const task = await taskFor(request, request.params.taskId)
      const q = (request.query.path ?? '').trim().toLowerCase()
      if (!q) return { entries: [] }
      return { entries: await searchFiles(task.dir, q, Math.min(Number(request.query.limit ?? 100), 200)) }
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.get<{ Params: Params; Querystring: ContentQuery }>('/tasks/:taskId/files/content', async (request, reply) => {
    try {
      const task = await taskFor(request, request.params.taskId)
      const rel = cleanRel(request.query.path)
      return await contentIn(reply, task.dir, request.query, `/api/tasks/${request.params.taskId}/files/download?path=${encodeURIComponent(rel)}`)
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.get<{ Params: Params; Querystring: ContentQuery & { page?: string } }>('/tasks/:taskId/files/preview-image', async (request, reply) => {
    try {
      const task = await taskFor(request, request.params.taskId)
      const target = await storage.resolve(task.dir, request.query.path)
      const kind = previewKind(path.basename(target))
      if (kind === 'image') {
        if ((/\.(heic|heif)$/i.test(target) || /\.(heic|heif)$/i.test(request.query.path ?? '')) && options.convertImage) {
          const jpeg = await options.convertImage(target)
          if (jpeg) return reply.header('content-type', 'image/jpeg').send(jpeg)
          return reply.code(422).send({ error: { code: 'invalid_input', message: '这张 HEIC 照片转不出来；请选“兼容格式”再发，或截图。' } })
        }
        const info = await stat(target)
        return reply
          .header('content-type', mimeOf(target))
          .header('content-length', String(info.size))
          .send(await safeStream(task.dir, target))
      }
      if (kind !== 'office' && kind !== 'pdf') {
        return reply.code(409).send({ error: { code: 'conflict', message: 'this file has no page preview' } })
      }
      const page = Number(request.query.page ?? '1')
      const rendered = await renderPreviewPage(target, cacheDir, kind, Number.isFinite(page) ? page : 1, office)
      return reply
        .header('content-type', 'image/png')
        .header('x-page-count', String(rendered.pages))
        .header('x-page', String(rendered.page))
        .header('cache-control', 'private, max-age=300')
        .send(await safeStream(cacheDir, rendered.file))
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.put<{ Params: Params; Querystring: ContentQuery; Body: string }>('/tasks/:taskId/files/content', async (request, reply) => {
    try {
      const task = await taskFor(request, request.params.taskId, 'write')
      const rel = cleanRel(request.query.path)
      if (!rel) return reply.code(400).send({ error: { code: 'invalid_input', message: 'path is required' } })
      const target = path.join(task.dir, rel)
      const body = request.body
      if (typeof body !== 'string') return reply.code(400).send({ error: { code: 'invalid_input', message: 'send a text/plain body' } })
      if (await stat(target).then((info) => info.isFile(), () => false)) {
        await snapshotTask(task.dir, task.versionsRoot, `before-write-${rel}`, {
          dirMode: settings.dirMode,
          fileMode: settings.fileMode,
          retention: settings.versionRetention,
        })
      }
      const bytes = Buffer.byteLength(body)
      await quota.reserve(task.userId, bytes)
      try {
        await writeTextFile(task.dir, target, body, settings)
      } catch (error) {
        quota.settle(task.userId, bytes)
        throw error
      }
      quota.settle(task.userId, bytes)
      changed(request.params.taskId, rel, 'written')
      return { path: rel, bytes }
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.get<{ Params: Params; Querystring: ContentQuery }>('/tasks/:taskId/files/download', async (request, reply) => {
    try {
      const task = await taskFor(request, request.params.taskId)
      const target = await storage.resolve(task.dir, request.query.path)
      return serveContent(reply, target, cleanRel(request.query.path), true, `/api/tasks/${request.params.taskId}/files/download?path=${encodeURIComponent(cleanRel(request.query.path))}`)
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.get<{ Params: Params; Querystring: Listing }>('/tasks/:taskId/files/archive', async (request, reply) => {
    try {
      const task = await taskFor(request, request.params.taskId)
      const target = await storage.resolve(task.dir, request.query.path ?? '')
      return reply
        .header('content-type', 'application/zip')
        .header('content-disposition', contentDisposition('attachment', `${path.basename(target) || 'task'}.zip`))
        .send(await zipStream(task.dir, target))
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.post<{ Params: Params; Body: { path?: string } }>('/tasks/:taskId/files/mkdir', async (request, reply) => {
    try {
      const task = await taskFor(request, request.params.taskId, 'write')
      const response = await mkdirIn(reply, task.dir, request.body?.path)
      const rel = cleanRel(request.body?.path)
      if (rel) changed(request.params.taskId, rel, 'created')
      return response
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.post<{ Params: Params; Body: { from?: string; to?: string; overwrite?: boolean } }>('/tasks/:taskId/files/rename', async (request, reply) => {
    try {
      const task = await taskFor(request, request.params.taskId, 'write')
      return await renameIn(reply, task.dir, request.body?.from, request.body?.to, {
        overwrite: request.body?.overwrite,
        task: { dir: task.dir, versionsRoot: task.versionsRoot, id: request.params.taskId },
      })
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.delete<{ Params: Params; Querystring: Listing }>('/tasks/:taskId/files', async (request, reply) => {
    try {
      const task = await taskFor(request, request.params.taskId, 'write')
      const rel = cleanRel(request.query.path)
      if (!rel) return reply.code(400).send({ error: { code: 'invalid_input', message: 'path is required' } })
      if (HIDDEN_DIRS.includes(rel.split('/')[0] ?? '')) {
        return reply.code(409).send({ error: { code: 'conflict', message: 'cannot delete a hidden dir directly' } })
      }
      const target = path.join(task.dir, rel)
      await snapshotTask(task.dir, task.versionsRoot, `before-delete-${rel}`, {
        dirMode: settings.dirMode,
        fileMode: settings.fileMode,
        retention: settings.versionRetention,
      })
      const entry = await trashEntry(task.dir, task.trashDir, target)
      changed(request.params.taskId, rel, 'deleted')
      return { trashed: entry }
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.get<{ Params: Params }>('/tasks/:taskId/trash', async (request, reply) => {
    try {
      const task = await taskFor(request, request.params.taskId)
      return { entries: await listTrash(task.trashDir) }
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.post<{ Params: Params; Body: { id?: string } }>('/tasks/:taskId/trash/restore', async (request, reply) => {
    try {
      const task = await taskFor(request, request.params.taskId, 'write')
      const id = request.body?.id
      if (!id) return reply.code(400).send({ error: { code: 'invalid_input', message: 'id is required' } })
      const entry = await restoreTrash(task.dir, task.trashDir, id)
      changed(request.params.taskId, entry.path, 'created')
      return entry
    } catch (error) {
      return fail(reply, error)
    }
  })

  // --- uploads --------------------------------------------------------------

  app.post<{ Params: Params; Querystring: Listing }>('/tasks/:taskId/files/upload', async (request, reply) => {
    try {
      const task = await taskFor(request, request.params.taskId, 'write')
      return await uploadIn(request, reply, task.dir, cleanRel(request.query.path ?? 'uploads'), { userId: task.userId, taskId: request.params.taskId })
    } catch (error) {
      return fail(reply, error)
    }
  })

  // --- versions -------------------------------------------------------------

  app.get<{ Params: Params }>('/tasks/:taskId/versions', async (request, reply) => {
    try {
      const task = await taskFor(request, request.params.taskId)
      return { versions: await listVersions(task.versionsRoot) }
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.post<{ Params: Params; Body: { reason?: string } }>('/tasks/:taskId/versions', async (request, reply) => {
    try {
      const task = await taskFor(request, request.params.taskId, 'write')
      const info = await snapshotTask(task.dir, task.versionsRoot, request.body?.reason ?? 'manual', {
        dirMode: settings.dirMode,
        fileMode: settings.fileMode,
        retention: settings.versionRetention,
      })
      return reply.code(201).send({ version: info })
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.get<{ Params: { taskId: string; n: string }; Querystring: Listing }>('/tasks/:taskId/versions/:n/files', async (request, reply) => {
    try {
      const task = await taskFor(request, request.params.taskId)
      const base = await versionBase(task.versionsRoot, request.params.n)
      const dir = await storage.resolve(base, request.query.path)
      return { n: Number(request.params.n), path: request.query.path ?? '', ...(await listDir(base, dir, { showHidden: true })) }
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.get<{ Params: { taskId: string; n: string }; Querystring: ContentQuery }>('/tasks/:taskId/versions/:n/files/content', async (request, reply) => {
    try {
      const task = await taskFor(request, request.params.taskId)
      const base = await versionBase(task.versionsRoot, request.params.n)
      const target = await storage.resolve(base, request.query.path)
      const rel = cleanRel(request.query.path)
      return serveContent(reply, target, rel, request.query.download === '1', `/api/tasks/${request.params.taskId}/versions/${request.params.n}/files/content?path=${encodeURIComponent(rel)}&download=1`)
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.post<{ Params: { taskId: string; n: string } }>('/tasks/:taskId/versions/:n/restore', async (request, reply) => {
    try {
      const task = await taskFor(request, request.params.taskId, 'write')
      await versionBase(task.versionsRoot, request.params.n)
      const info = await restoreVersion(task.dir, task.versionsRoot, Number(request.params.n), {
        dirMode: settings.dirMode,
        fileMode: settings.fileMode,
        retention: settings.versionRetention,
      })
      changed(request.params.taskId, '', 'written')
      return { restored: info }
    } catch (error) {
      return fail(reply, error)
    }
  })

  // --- shared spaces --------------------------------------------------------

  app.get('/storage/spaces', async (request, reply) => {
    try {
      const userId = await userIdOf(request)
      if (!userId) throw new StorageError('forbidden', 'sign in first')
      return { spaces: (await storage.sharedSpaces(userId)).map((space) => ({ name: space.name })) }
    } catch (error) {
      return fail(reply, error)
    }
  })

  const spaceFor = async (request: FastifyRequest, name: string) => {
    const userId = await userIdOf(request)
    const mode = userId ? await storage.sharedMode(name, userId) : null
    if (!userId || !mode) throw new StorageError('not_found', 'shared space not found')
    return { userId, base: await storage.resolveExistingDir(storage.shared(name)), mode }
  }

  app.get<{ Params: { name: string }; Querystring: Listing }>('/storage/spaces/:name/files', async (request, reply) => {
    try {
      const space = await spaceFor(request, request.params.name)
      return { mode: space.mode, ...(await listIn(space.base, request.query, false)) }
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.get<{ Params: { name: string }; Querystring: ContentQuery }>('/storage/spaces/:name/files/content', async (request, reply) => {
    try {
      const space = await spaceFor(request, request.params.name)
      const rel = cleanRel(request.query.path)
      return await contentIn(reply, space.base, request.query, `/api/storage/spaces/${request.params.name}/files/content?path=${encodeURIComponent(rel)}&download=1`)
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.post<{ Params: { name: string }; Querystring: Listing }>('/storage/spaces/:name/files/upload', async (request, reply) => {
    try {
      const space = await spaceFor(request, request.params.name)
      requireWriter(space)
      return await uploadIn(request, reply, space.base, cleanRel(request.query.path ?? ''))
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.post<{ Params: { name: string }; Body: { path?: string } }>('/storage/spaces/:name/files/mkdir', async (request, reply) => {
    try {
      const space = await spaceFor(request, request.params.name)
      requireWriter(space)
      return await mkdirIn(reply, space.base, request.body?.path)
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.post<{ Params: { name: string }; Body: { from?: string; to?: string } }>('/storage/spaces/:name/files/rename', async (request, reply) => {
    try {
      const space = await spaceFor(request, request.params.name)
      requireWriter(space)
      return await renameIn(reply, space.base, request.body?.from, request.body?.to)
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.delete<{ Params: { name: string }; Querystring: Listing }>('/storage/spaces/:name/files', async (request, reply) => {
    try {
      const space = await spaceFor(request, request.params.name)
      requireWriter(space)
      const rel = cleanRel(request.query.path)
      if (!rel) return reply.code(400).send({ error: { code: 'invalid_input', message: 'path is required' } })
      await rm(await storage.resolve(space.base, rel), { recursive: true, force: true })
      return { removed: true }
    } catch (error) {
      return fail(reply, error)
    }
  })

  // --- usage ----------------------------------------------------------------

  app.get('/storage/usage', async (request, reply) => {
    try {
      const userId = await userIdOf(request)
      if (!userId) throw new StorageError('forbidden', 'sign in first')
      return await quota.usage(userId)
    } catch (error) {
      return fail(reply, error)
    }
  })

  // --- shares ---------------------------------------------------------------

  app.post<{ Body: { taskId?: string; path?: string; expiresAt?: string } }>('/files/share', async (request, reply) => {
    try {
      const body = request.body ?? {}
      if (!body.taskId) return reply.code(400).send({ error: { code: 'invalid_input', message: 'taskId is required' } })
      const task = await taskFor(request, body.taskId)
      const rel = cleanRel(body.path)
      await storage.resolve(task.dir, rel)
      const expiresAt = resolveExpiry(body.expiresAt)
      const token = mintShare(options.shareSecret, { userId: task.userId, taskId: body.taskId, path: rel, expiresAt })
      return { url: `/api/shared-files/${token}`, expiresAt: new Date(expiresAt).toISOString() }
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.get<{ Params: { token: string }; Querystring: ContentQuery }>(
    '/shared-files/:token',
    async (request, reply) => {
    try {
      const share = verifyShare(options.shareSecret, request.params.token)
      const userId = await userIdOf(request)
      if (!userId || userId !== share.userId) throw new StorageError('not_found', 'share link belongs to another user')
      const dir = await storage.resolveExistingDir(storage.task(share.userId, share.taskId))
      const target = await storage.resolve(dir, share.path)
      const info = await stat(target)
      if (info.isDirectory()) {
        return reply
          .header('content-type', 'application/zip')
          .header('content-disposition', contentDisposition('attachment', `${path.basename(target)}.zip`))
          .send(await zipStream(dir, target))
      }
      return serveContent(reply, target, share.path, request.query.download === '1', `${request.url.split('?')[0]}?download=1`)
    } catch (error) {
      return fail(reply, error)
    }
    },
  )

  // --- deliverables ---------------------------------------------------------

  app.get<{ Params: Params }>('/tasks/:taskId/deliverables', async (request, reply) => {
    try {
      await taskFor(request, request.params.taskId)
      return { deliverables: await listDeliverables(storage.deliverable(request.params.taskId)) }
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.post<{ Params: Params; Body: { paths?: string[] } }>('/tasks/:taskId/deliverables', async (request, reply) => {
    try {
      const task = await taskFor(request, request.params.taskId, 'write')
      const paths = (request.body?.paths ?? []).map((entry) => cleanRel(entry)).filter(Boolean)
      if (paths.length === 0) return reply.code(400).send({ error: { code: 'invalid_input', message: 'paths is required' } })
      const manifest = await publishDeliverables(
        task.dir,
        storage.deliverable(request.params.taskId),
        request.params.taskId,
        paths,
      )
      await snapshotTask(task.dir, task.versionsRoot, 'delivered', {
        dirMode: settings.dirMode,
        fileMode: settings.fileMode,
        retention: settings.versionRetention,
      })
      return reply.code(201).send({ deliverables: manifest.items })
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.get<{ Params: Params; Querystring: Listing }>('/deliverables/:taskId/download', async (request, reply) => {
    try {
      const userId = await userIdOf(request)
      const byId = options.deliverableById?.(request.params.taskId) ?? null
      if (byId) {
        const deliverableOwner = await owner(byId.taskId)
        const token = typeof request.query.token === 'string' ? request.query.token : ''
        const shared = token !== '' && options.shareTask?.(token) === byId.taskId
        const member = !!userId && (await options.canReadTask?.(byId.taskId, userId)) === true
        if (!userId || (deliverableOwner !== userId && !shared && !member)) {
          throw new StorageError('not_found', 'deliverable not found')
        }
        return serveContent(reply, byId.file, byId.name, true, `/api/deliverables/${request.params.taskId}/download`)
      }
      const ownerId = await owner(request.params.taskId)
      const member = !!userId && (await options.canReadTask?.(request.params.taskId, userId)) === true
      if (!userId || (ownerId !== userId && !member)) throw new StorageError('not_found', 'deliverable not found')
      const base = await storage.resolveExistingDir(storage.deliverable(request.params.taskId))
      const rel = cleanRel(request.query.path)
      if (!rel) {
        return reply
          .header('content-type', 'application/zip')
          .header('content-disposition', contentDisposition('attachment', `${request.params.taskId}.zip`))
          .send(await zipStream(base, base))
      }
      const target = await storage.resolve(base, rel)
      return serveContent(reply, target, rel, true, `/api/deliverables/${request.params.taskId}/download?path=${encodeURIComponent(rel)}`)
    } catch (error) {
      return fail(reply, error)
    }
  })

  // --- admin ----------------------------------------------------------------

  const assertAdmin = async (request: FastifyRequest): Promise<void> => {
    if (await adminOf(request)) return
    throw new StorageError('forbidden', 'admin only')
  }

  app.get('/admin/usage', async (request, reply) => {
    try {
      await assertAdmin(request)
      const users = options.listUsers ? await options.listUsers() : await scanUsers(storage)
      const usage = []
      for (const user of users) usage.push(await quota.usage(user.id))
      return { users: usage, spaces: await storage.sharedSpaces(), maxUploadBytes: MAX_UPLOAD_BYTES }
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.post<{ Body: { name?: string; grants?: { userId: string; mode: 'ro' | 'rw' }[] } }>('/admin/spaces', async (request, reply) => {
    try {
      await assertAdmin(request)
      if (!request.body?.name) return reply.code(400).send({ error: { code: 'invalid_input', message: 'name is required' } })
      return reply.code(201).send({ space: await storage.createShared(request.body.name, request.body.grants ?? []) })
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.patch<{ Params: { name: string }; Body: { grants?: { userId: string; mode: 'ro' | 'rw' }[] } }>('/admin/spaces/:name', async (request, reply) => {
    try {
      await assertAdmin(request)
      return { space: await storage.setSharedGrants(request.params.name, request.body?.grants ?? []) }
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.delete<{ Params: { name: string } }>('/admin/spaces/:name', async (request, reply) => {
    try {
      await assertAdmin(request)
      await storage.removeShared(request.params.name)
      return { removed: true }
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.post<{ Body: { taskId?: string } }>('/admin/trash/purge', async (request) => {
    await assertAdmin(request)
    const taskId = request.body?.taskId
    if (taskId) {
      const ownerId = await owner(taskId)
      if (!ownerId) return { purged: 0 }
      return { purged: await purgeTrash(storage.trash(ownerId, taskId), storage.settings.trashRetentionDays) }
    }
    let purged = 0
    for (const user of await scanUsers(storage)) {
      const tasks = await readdir(storage.tasksRoot(user.id)).catch(() => [] as string[])
      for (const task of tasks) {
        purged += await purgeTrash(storage.trash(user.id, task), storage.settings.trashRetentionDays)
      }
    }
    return { purged }
  })

  const purgeWake = new DueTimer(() => {
    void purgeAllTrash(storage)
      .catch(() => undefined)
      .finally(() => void armPurge())
  })
  const hasTrash = async (): Promise<boolean> => {
    for (const user of await scanUsers(storage)) {
      const tasks = await readdir(path.join(storage.metaRoot(), 'trash', user.id)).catch(() => [] as string[])
      if (tasks.length > 0) return true
    }
    return false
  }
  const armPurge = async (): Promise<void> => {
    if (await hasTrash()) purgeWake.in(24 * 60 * 60 * 1000)
    else purgeWake.cancel()
  }
  void armPurge()
  app.addHook('onClose', async () => purgeWake.cancel())
}

async function purgeAllTrash(storage: Storage): Promise<void> {
  for (const user of await scanUsers(storage)) {
    const tasks = await readdir(path.join(storage.metaRoot(), 'trash', user.id)).catch(() => [] as string[])
    for (const task of tasks) {
      await purgeTrash(storage.trash(user.id, task), storage.settings.trashRetentionDays).catch(() => undefined)
    }
  }
}

async function scanUsers(storage: Storage): Promise<{ id: string }[]> {
  const names = await readdir(path.join(storage.root, 'users')).catch(() => [] as string[])
  return names.map((id) => ({ id }))
}

function resolveExpiry(raw: string | undefined): number {
  const fallback = Date.now() + 7 * 24 * 60 * 60 * 1000
  if (!raw) return fallback
  const parsed = Date.parse(raw)
  if (Number.isNaN(parsed)) throw new StorageError('invalid_input', 'expiresAt must be ISO-8601')
  if (parsed <= Date.now()) throw new StorageError('invalid_input', 'expiresAt is in the past')
  return parsed
}

export { Storage }
