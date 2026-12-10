import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'

import { FileStore } from '@tus/file-store'
import { Server } from '@tus/server'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'

import type { Db } from '../db.js'
import { safeFilename, StorageError, type Storage } from '@atelier/storage'
import { addDailyUpload, assertDailyUpload } from './daily.js'
import { finishUpload, TRANSFORMS, UploadError, type Transform } from './finish.js'

const MAX_UPLOAD_BYTES = 512 * 1024 * 1024
const SHA256 = /^[0-9a-f]{64}$/

export interface TusOptions {
  storage: Storage
  db: Db
  thumbsDir: string
  dailyBytes: number
  userIdOf: (request: FastifyRequest) => Promise<string | null> | string | null
  taskFor: (request: FastifyRequest, taskId: string) => Promise<{ userId: string; dir: string }>
  reserve: (userId: string, bytes: number) => Promise<void>
  settle: (userId: string, bytes: number) => void
  canWriteTask: (taskId: string, userId: string) => Promise<boolean> | boolean
  publish: (taskId: string, rel: string) => void
  wake: () => void
}

interface Auth {
  callerId: string
  taskId: string
  ownerId: string
  dir: string
}

function rethrow(error: unknown): never {
  if (error instanceof UploadError) tusError(error.status, error.code, error.message)
  if (error instanceof StorageError) tusError(error.status, error.code, error.message)
  throw error
}

const taskOf = (url: string): string | undefined => /^\/api\/tasks\/([^/]+)\/files\/tus/.exec(new URL(url, 'http://x').pathname)?.[1]

function tusError(status: number, code: string, message: string): never {
  throw { status_code: status, body: `${JSON.stringify({ error: { code, message } })}\n` }
}

const auth = new WeakMap<FastifyRequest['raw'], Auth>()

interface TusRequest {
  runtime?: { node?: { req?: FastifyRequest['raw'] } }
}

/** The srvx Request keeps the node request here; hooks run after that is set. */
function authOf(req: unknown): Auth | undefined {
  const raw = (req as TusRequest).runtime?.node?.req
  return raw ? auth.get(raw) : undefined
}

export async function registerTus(app: FastifyInstance, options: TusOptions): Promise<void> {
  const store = new FileStore({ directory: path.join(options.storage.root, 'tmp', 'tus'), expirationPeriodInMilliseconds: 24 * 60 * 60_000 })
  await mkdir(path.join(options.storage.root, 'tmp', 'tus'), { recursive: true })

  const server = new Server({
    path: '/api',
    datastore: store,
    relativeLocation: true,
    maxSize: MAX_UPLOAD_BYTES,
    generateUrl: (req, { id }) => `${new URL(req.url ?? '/', 'http://x').pathname.replace(/\/$/, '')}/${id}`,
    namingFunction: () => randomUUID(),
    onUploadCreate: async (req, upload) => {
      try {
        const found = authOf(req)
        if (!found) tusError(401, 'unauthorized', '先登录')
        const meta = upload.metadata ?? {}
        const name = meta.filename
        const sha = meta.sha256
        const transform = meta.transform as Transform | undefined
        if (!name) tusError(400, 'invalid_input', '缺文件名')
        if (!sha || !SHA256.test(sha)) tusError(400, 'invalid_input', '缺内容哈希')
        if (!transform || !TRANSFORMS.includes(transform)) tusError(400, 'invalid_input', '转换类型不对')
        if (upload.size === undefined) tusError(400, 'invalid_input', '要带 Upload-Length')
        if (upload.size > MAX_UPLOAD_BYTES) tusError(413, 'too_large', '文件超过 512 MB，压小一点再传')
        if (!(await options.canWriteTask(found.taskId, found.callerId))) tusError(403, 'forbidden', '没有写权限')
        assertDailyUpload(options.db, found.callerId, upload.size, options.dailyBytes)
        options.wake()
        return { metadata: { ...meta, filename: safeFilename(name), userId: found.callerId, taskId: found.taskId } }
      } catch (error) {
        rethrow(error)
      }
    },
    onIncomingRequest: async (req, uploadId) => {
      const found = authOf(req)
      if (!found) tusError(401, 'unauthorized', '先登录')
      const taskId = taskOf(req.url ?? '')
      if (!taskId || taskId !== found.taskId) tusError(403, 'bad_scope', '上传不属于这个任务')
      // Creation has only the client metadata so far; the upload id is new.
      if (req.method === 'POST') return
      const upload = await store.getUpload(uploadId).catch(() => undefined)
      if (!upload) tusError(404, 'not_found', '上传不存在或已过期')
      if (upload.metadata?.userId !== found.callerId || upload.metadata?.taskId !== found.taskId) {
        tusError(403, 'bad_scope', '上传不属于你')
      }
      if (!(await options.canWriteTask(found.taskId, found.callerId))) tusError(403, 'forbidden', '没有写权限')
    },
    onUploadFinish: async (_req, upload) => {
      if (!upload.storage?.path) throw new Error('tus store gave no path')
      const owner = authOf(_req)?.ownerId ?? upload.metadata!.userId!
      try {
        assertDailyUpload(options.db, upload.metadata!.userId!, upload.size ?? 0, options.dailyBytes)
      } catch (error) {
        rethrow(error)
      }
      const result = await finishUpload(
        {
          root: options.storage.root,
          thumbsDir: options.thumbsDir,
          reserve: options.reserve,
          settle: options.settle,
          record: (row) => {
            options.db.recordUploadHash({
              caller_id: row.callerId,
              sha256: row.sha256,
              transform: row.transform,
              source_size: row.sourceSize,
              stored_size: row.storedSize,
              source_task_id: row.taskId,
              source_path: row.rel,
              source_mtime_ms: row.mtimeMs,
              created_at: Date.now(),
            })
          },
        },
        {
          callerId: upload.metadata!.userId!,
          quotaUserId: owner,
          taskId: upload.metadata!.taskId!,
          targetDir: path.join(options.storage.task(owner, upload.metadata!.taskId!), 'uploads'),
          temp: upload.storage.path,
          name: upload.metadata!.filename!,
          transform: upload.metadata!.transform as Transform,
          sha256: upload.metadata!.sha256!,
          sourceSize: upload.size ?? 0,
        },
      ).catch(async (error: unknown) => {
        await store.configstore.delete(upload.id).catch(() => undefined)
        rethrow(error)
      })
      addDailyUpload(options.db, upload.metadata!.userId!, result.size)
      options.publish(upload.metadata!.taskId!, result.rel)
      options.wake()
      return { headers: { 'X-Atelier-Stored-Path': encodeURIComponent(result.rel) } }
    },
  })

  const handle = async (request: FastifyRequest<{ Params: { taskId: string } }>, reply: FastifyReply): Promise<void> => {
    const { taskId } = request.params
    const callerId = await options.userIdOf(request)
    if (!callerId) throw new UploadError(401, 'unauthorized', '先登录')
    const task = await options.taskFor(request, taskId)
    auth.set(request.raw, { callerId, taskId, ownerId: task.userId, dir: task.dir })
    reply.hijack()
    await server.handle(request.raw, reply.raw)
  }

  app.post<{ Params: { taskId: string } }>('/tasks/:taskId/files/tus', handle)
  for (const method of ['HEAD', 'PATCH', 'DELETE'] as const) app.route<{ Params: { taskId: string } }>({ method, url: '/tasks/:taskId/files/tus/*', handler: handle })
}
