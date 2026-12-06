import { constants, createReadStream } from 'node:fs'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'

import {
  HIDDEN_DIRS,
  Quota,
  StorageError,
  cleanRel,
  listDir,
  mimeOf,
  openBeneath,
  openRoot,
  previewKind,
  relativeInside,
  readText,
  safeFilename,
  writeFileAtomic,
  zipStream,
  type Storage,
} from '@atelier/storage'
import type { Readable } from 'node:stream'
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'

import type { SessionUser } from './auth.js'
import type { Db, ProjectRow } from './db.js'
import { HttpError, type TaskManager } from './tasks.js'

const MAX_PROMPT = 16_000
const MAX_UPLOAD_BYTES = Number(process.env.STORAGE_MAX_UPLOAD_BYTES ?? 512 * 1024 * 1024)
const ICONS = ['folder', 'briefcase', 'flask', 'pen', 'megaphone', 'code', 'chart', 'book', 'rocket', 'star']
const COLORS = ['seal', 'blue', 'green', 'amber', 'rose', 'violet', 'slate']
type Role = 'owner' | 'edit' | 'read'

export interface ProjectRoutesOptions {
  db: Db
  storage: Storage
  tasks: TaskManager
  resolveUser: (request: FastifyRequest) => SessionUser | null
  quotaFor: (userId: string) => Promise<number>
}

function fail(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof StorageError) {
    const code = error.code === 'escape' || error.code === 'internal' ? 'invalid_input' : error.code
    return reply.code(error.status).send({ error: { code, message: error.message } })
  }
  const failure = error as NodeJS.ErrnoException
  if (failure.code === 'ENOENT') return reply.code(404).send({ error: { code: 'not_found', message: 'not found' } })
  if (failure.code === 'EEXIST') return reply.code(409).send({ error: { code: 'conflict', message: 'already exists' } })
  throw error
}

function contentDisposition(kind: 'inline' | 'attachment', name: string): string {
  const ascii = name.replace(/[^\w.-]+/g, '_')
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

/** Same answer for absent projects and non-members: existence is not leaked. */
export const projectRoutes: FastifyPluginAsync<ProjectRoutesOptions> = async (app, options) => {
  const { db, storage, tasks } = options
  const settings = storage.settings
  const quota = new Quota({
    limit: (userId) => options.quotaFor(userId),
    scan: (userId) => [
      storage.home(userId),
      storage.tasksRoot(userId),
      ...db.projectsOwned(userId).map((row) => storage.project(row.id)),
    ],
  })

  const requireUser = (request: FastifyRequest): SessionUser => {
    const user = options.resolveUser(request)
    if (!user) throw new HttpError(401, 'unauthorized', 'login required')
    return user
  }

  const access = (request: FastifyRequest, projectId: string, mode: 'read' | 'write' = 'read') => {
    const user = requireUser(request)
    const project = db.project(projectId)
    if (!project) throw new HttpError(404, 'not_found', 'project not found')
    const role: Role | null = user.id === 'ops' ? 'owner' : db.projectRole(project.id, user.id)
    if (!role) throw new HttpError(404, 'not_found', 'project not found')
    if (mode === 'write' && role === 'read') throw new HttpError(403, 'forbidden', 'project is read-only for you')
    return { user, project, role }
  }

  const view = (project: ProjectRow, role: Role) => {
    const owner = db.user(project.owner_id)
    return {
      id: project.id,
      name: project.name,
      description: project.description,
      requirements: project.requirements,
      icon: project.icon,
      color: project.color,
      role,
      owner: owner ? { id: owner.id, username: owner.username, displayName: owner.display_name } : null,
      createdAt: new Date(project.created_at).toISOString(),
      updatedAt: new Date(project.updated_at).toISOString(),
    }
  }

  const projectDir = async (projectId: string): Promise<string> => storage.createProject(projectId)

  const serveContent = async (reply: FastifyReply, base: string, target: string, rel: string, download: boolean) => {
    const info = await stat(target)
    const name = path.basename(target)
    if (info.isDirectory()) {
      return reply
        .header('content-type', 'application/zip')
        .header('content-disposition', contentDisposition('attachment', `${name}.zip`))
        .send(await zipStream(path.dirname(target), target))
    }
    const kind = previewKind(name)
    if (!download && kind === 'text' && info.size <= 2 * 1024 * 1024) {
      const { text, truncated } = await readText(base, target)
      return { kind, path: rel, name, mime: mimeOf(name), size: info.size, truncated, text }
    }
    const stream = async (): Promise<Readable> => {
      const root = await openRoot(base)
      try {
        const inner = relativeInside(root.real, target)
        if (inner === null) throw new Error('file escapes project')
        const handle = await openBeneath(root.dir, inner, constants.O_RDONLY | constants.O_NONBLOCK)
        return handle.createReadStream()
      } finally {
        await root.dir.close().catch(() => undefined)
      }
    }
    if (!download && (kind === 'image' || kind === 'pdf')) {
      return reply
        .header('content-type', mimeOf(name))
        .header('content-length', String(info.size))
        .header('content-disposition', contentDisposition('inline', name))
        .send(await stream())
    }
    if (!download) {
      return { kind: 'binary', path: rel, name, mime: mimeOf(name), size: info.size }
    }
    return reply
      .header('content-type', mimeOf(name))
      .header('content-length', String(info.size))
      .header('content-disposition', contentDisposition('attachment', name))
      .send(await stream())
  }

  // ---- projects ------------------------------------------------------------

  app.get('/projects', async (request) => {
    const user = requireUser(request)
    const rows = user.id === 'ops' ? db.allProjects().map((row) => ({ ...row, access: 'edit' as const })) : db.projectsFor(user.id)
    const counts = db.projectTaskCounts(rows.map((row) => row.id))
    return {
      projects: rows.map((row) => ({
        id: row.id,
        name: row.name,
        description: row.description,
        icon: row.icon,
        color: row.color,
        role: row.owner_id === user.id ? 'owner' : row.access,
        taskCount: counts.get(row.id) ?? 0,
        updatedAt: new Date(row.updated_at).toISOString(),
      })),
    }
  })

  app.post<{ Body: Record<string, unknown> }>('/projects', async (request, reply) => {
    const user = requireUser(request)
    if (user.id === 'ops') throw new HttpError(400, 'invalid_input', 'log in as a user to create projects')
    const name = typeof request.body?.name === 'string' ? request.body.name.trim().slice(0, 80) : ''
    if (name === '') throw new HttpError(400, 'invalid_input', 'name is required')
    const description = typeof request.body?.description === 'string' ? request.body.description.slice(0, 2_000) : ''
    const requirements = typeof request.body?.requirements === 'string' ? request.body.requirements.slice(0, 8_000) : ''
    const icon = typeof request.body?.icon === 'string' && ICONS.includes(request.body.icon) ? request.body.icon : 'folder'
    const color = typeof request.body?.color === 'string' && COLORS.includes(request.body.color) ? request.body.color : 'seal'
    const id = crypto.randomUUID()
    await storage.createProject(id)
    let project: ProjectRow
    try {
      project = db.createProject({ id, ownerId: user.id, name, description, requirements, icon, color })
    } catch (error) {
      await rm(storage.project(id), { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
    return reply.code(201).send({ project: view(project, 'owner') })
  })

  app.get<{ Params: { id: string } }>('/projects/:id', async (request) => {
    const { project, role } = access(request, request.params.id)
    return {
      project: view(project, role),
      members: db.projectMembers(project.id).map((member) => ({
        id: member.user_id,
        username: member.username,
        displayName: member.display_name,
        access: member.user_id === project.owner_id ? 'owner' : member.access,
      })),
    }
  })

  app.patch<{ Params: { id: string }; Body: Record<string, unknown> }>('/projects/:id', async (request) => {
    const { project, role } = access(request, request.params.id, 'write')
    const body = request.body ?? {}
    const patch: { name?: string; description?: string; requirements?: string; icon?: string; color?: string } = {}
    if (typeof body.name === 'string') {
      const name = body.name.trim().slice(0, 80)
      if (name === '') throw new HttpError(400, 'invalid_input', 'name is empty')
      patch.name = name
    }
    if (typeof body.description === 'string') patch.description = body.description.slice(0, 2_000)
    if (typeof body.requirements === 'string') patch.requirements = body.requirements.slice(0, 8_000)
    if (typeof body.icon === 'string' && ICONS.includes(body.icon)) patch.icon = body.icon
    if (typeof body.color === 'string' && COLORS.includes(body.color)) patch.color = body.color
    db.updateProject(project.id, patch)
    const fresh = db.project(project.id)!
    return { project: view(fresh, role) }
  })

  app.delete<{ Params: { id: string } }>('/projects/:id', async (request) => {
    const { user, project, role } = access(request, request.params.id, 'write')
    if (role !== 'owner' && user.id !== 'ops') throw new HttpError(403, 'forbidden', 'only the owner can delete a project')
    db.deleteProject(project.id)
    await rm(storage.project(project.id), { recursive: true, force: true }).catch(() => undefined)
    return { deleted: true }
  })

  // ---- members -------------------------------------------------------------

  app.get<{ Params: { id: string } }>('/projects/:id/members', async (request) => {
    const { project } = access(request, request.params.id)
    return {
      members: db.projectMembers(project.id).map((member) => ({
        id: member.user_id,
        username: member.username,
        displayName: member.display_name,
        access: member.user_id === project.owner_id ? 'owner' : member.access,
      })),
    }
  })

  app.post<{ Params: { id: string }; Body: { username?: unknown; access?: unknown } }>('/projects/:id/members', async (request, reply) => {
    const { project } = access(request, request.params.id, 'write')
    const username = typeof request.body?.username === 'string' ? request.body.username.trim().toLowerCase() : ''
    if (username === '') throw new HttpError(400, 'invalid_input', 'username is required')
    const target = db.userByUsername(username)
    if (!target || target.disabled === 1) throw new HttpError(404, 'not_found', 'user not found')
    if (db.projectMember(project.id, target.id)) throw new HttpError(409, 'conflict', 'already a member')
    const memberAccess = request.body?.access === 'read' ? 'read' : 'edit'
    db.addProjectMember(project.id, target.id, memberAccess)
    return reply.code(201).send({ member: { id: target.id, username: target.username, displayName: target.display_name, access: memberAccess } })
  })

  app.patch<{ Params: { id: string; userId: string }; Body: { access?: unknown } }>('/projects/:id/members/:userId', async (request) => {
    const { project } = access(request, request.params.id, 'write')
    const member = db.projectMember(project.id, request.params.userId)
    if (!member) throw new HttpError(404, 'not_found', 'member not found')
    if (request.params.userId === project.owner_id) throw new HttpError(409, 'conflict', 'owner access is fixed')
    const memberAccess = request.body?.access === 'read' ? 'read' : 'edit'
    db.setProjectMemberAccess(project.id, request.params.userId, memberAccess)
    return { member: { id: member.user_id, access: memberAccess } }
  })

  app.delete<{ Params: { id: string; userId: string } }>('/projects/:id/members/:userId', async (request) => {
    const { project } = access(request, request.params.id, 'write')
    if (request.params.userId === project.owner_id) throw new HttpError(409, 'conflict', 'cannot remove the owner')
    db.removeProjectMember(project.id, request.params.userId)
    db.deleteSharesByProjectCreator(project.id, request.params.userId)
    return { removed: true }
  })

  // ---- files ---------------------------------------------------------------

  app.get<{ Params: { id: string }; Querystring: { path?: string; cursor?: string; limit?: string } }>(
    '/projects/:id/files',
    async (request, reply) => {
      try {
        const { project } = access(request, request.params.id)
        const base = await projectDir(project.id)
        const dir = await storage.resolve(base, request.query.path)
        const info = await stat(dir)
        if (!info.isDirectory()) {
          const rel = cleanRel(request.query.path)
          return { path: rel, entries: [{ name: path.basename(dir), path: rel, type: 'file', size: info.size, mtime: info.mtime.toISOString() }], nextCursor: null }
        }
        const result = await listDir(base, dir, {
          sort: 'name',
          direction: 'asc',
          ...(request.query.cursor === undefined ? {} : { cursor: request.query.cursor }),
          ...(request.query.limit === undefined ? {} : { limit: Number(request.query.limit) }),
        })
        return { path: request.query.path ?? '', ...result, hidden: HIDDEN_DIRS }
      } catch (error) {
        return fail(reply, error)
      }
    },
  )

  app.get<{ Params: { id: string }; Querystring: { path?: string; download?: string } }>(
    '/projects/:id/files/content',
    async (request, reply) => {
      try {
        const { project } = access(request, request.params.id)
        const base = await projectDir(project.id)
        const target = await storage.resolve(base, request.query.path)
        return serveContent(reply, base, target, cleanRel(request.query.path), request.query.download === '1')
      } catch (error) {
        return fail(reply, error)
      }
    },
  )

  app.get<{ Params: { id: string }; Querystring: { path?: string } }>('/projects/:id/files/download', async (request, reply) => {
    try {
      const { project } = access(request, request.params.id)
      const base = await projectDir(project.id)
      const target = await storage.resolve(base, request.query.path)
      return serveContent(reply, base, target, cleanRel(request.query.path), true)
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.post<{ Params: { id: string }; Querystring: { path?: string } }>('/projects/:id/files/upload', async (request, reply) => {
    try {
      const { project } = access(request, request.params.id, 'write')
      const base = await projectDir(project.id)
      const dirRel = cleanRel(request.query.path ?? '')
      const dir = await storage.resolve(base, dirRel, { allowMissing: true })
      await mkdir(dir, { recursive: true })
      const stored: { path: string; name: string; size: number }[] = []
      for await (const part of request.parts()) {
        if (part.type !== 'file') continue
        const safeName = safeFilename(part.filename)
        let target = path.join(dir, safeName)
        for (let n = 2; await stat(target).then(() => true, () => false); n += 1) {
          target = path.join(dir, safeName.replace(/(\.[^.]+)?$/, ` (${n})$1`))
        }
        let written = 0
        const { bytes } = await writeFileAtomic(base, target, part.file, settings, (delta) => {
          written += delta
          if (written > MAX_UPLOAD_BYTES) part.file.destroy(new StorageError('invalid_input', `文件超过 ${Math.floor(MAX_UPLOAD_BYTES / 1024 / 1024)} MB，压小一点再传`, 413))
        })
        try {
          await quota.reserve(project.owner_id, bytes)
        } catch (error) {
          await rm(target, { force: true })
          throw error
        }
        quota.settle(project.owner_id, bytes)
        const rel = path.relative(base, target).split(path.sep).join('/')
        stored.push({ path: rel, name: safeName, size: bytes })
      }
      return reply.code(201).send({ files: stored })
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.post<{ Params: { id: string }; Body: { path?: string } }>('/projects/:id/files/mkdir', async (request, reply) => {
    try {
      const { project } = access(request, request.params.id, 'write')
      const base = await projectDir(project.id)
      const rel = cleanRel(request.body?.path)
      if (!rel) throw new HttpError(400, 'invalid_input', 'path is required')
      const target = await storage.resolve(base, rel, { allowMissing: true })
      await mkdir(target, { recursive: true })
      return reply.code(201).send({ path: rel })
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.post<{ Params: { id: string }; Body: { from?: string; to?: string } }>('/projects/:id/files/rename', async (request, reply) => {
    try {
      const { project } = access(request, request.params.id, 'write')
      const base = await projectDir(project.id)
      const from = cleanRel(request.body?.from)
      const to = cleanRel(request.body?.to)
      if (!from || !to) throw new HttpError(400, 'invalid_input', 'from and to are required')
      if (from === to) return { from, to }
      const source = await storage.resolve(base, from)
      const target = await storage.resolve(base, to, { allowMissing: true })
      if (await stat(target).then(() => true, () => false)) throw new HttpError(409, 'conflict', '已有同名文件')
      await rename(source, target)
      return { from, to }
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.delete<{ Params: { id: string }; Querystring: { path?: string } }>('/projects/:id/files', async (request, reply) => {
    try {
      const { project } = access(request, request.params.id, 'write')
      const base = await projectDir(project.id)
      const rel = cleanRel(request.query.path)
      if (!rel) throw new HttpError(400, 'invalid_input', 'path is required')
      await rm(await storage.resolve(base, rel), { recursive: true, force: true })
      return { removed: true }
    } catch (error) {
      return fail(reply, error)
    }
  })

  // ---- project tasks -------------------------------------------------------

  app.get<{ Params: { id: string }; Querystring: { limit?: string } }>('/projects/:id/tasks', async (request) => {
    const { project } = access(request, request.params.id)
    const limit = Math.min(Math.max(Number(request.query.limit ?? 100) || 100, 1), 200)
    return {
      tasks: db.tasksByProject(project.id, { limit }).map((row) => ({
        id: row.id,
        title: row.title,
        status: row.status,
        createdAt: new Date(row.created_at).toISOString(),
        finishedAt: row.finished_at === null ? null : new Date(row.finished_at).toISOString(),
        durationMs: Math.max(0, (row.finished_at ?? Date.now()) - row.created_at),
        owner: db.user(row.user_id)?.username ?? null,
        deliverables: db.deliverables(row.id).map((item) => ({
          id: item.id,
          name: item.name,
          size: item.size,
          mime: item.mime,
        })),
      })),
    }
  })

  app.post<{ Params: { id: string }; Body: { prompt?: unknown; attachments?: unknown } }>('/projects/:id/tasks', async (request, reply) => {
    const { user, project } = access(request, request.params.id)
    const prompt = typeof request.body?.prompt === 'string' ? request.body.prompt.trim().slice(0, MAX_PROMPT) : ''
    if (prompt === '') throw new HttpError(400, 'invalid_input', 'prompt is required')
    const attachments = Array.isArray(request.body?.attachments)
      ? request.body.attachments.filter((item): item is string => typeof item === 'string').slice(0, 10)
      : undefined
    const task = await tasks.create(user, {
      prompt,
      projectId: project.id,
      ...(attachments?.length ? { attachments } : {}),
    })
    const fresh = db.task(task.id) ?? task
    return reply.code(fresh.status === 'queued' ? 202 : 201).send({
      task: { id: fresh.id, status: fresh.status, queuePosition: fresh.queue_position, projectId: project.id },
    })
  })

  /** One click from a deliverable into the shared project files. */
  app.post<{ Params: { id: string; deliverableId: string } }>(
    '/tasks/:id/deliverables/:deliverableId/save-to-project',
    async (request, reply) => {
      const user = requireUser(request)
      const task = tasks.owned(request.params.id, user)
      if (!task.project_id) throw new HttpError(409, 'conflict', 'task is not in a project')
      const { project } = access(request, task.project_id, 'write')
      const row = db.deliverable(request.params.deliverableId)
      if (!row || row.task_id !== task.id) throw new HttpError(404, 'not_found', 'deliverable not found')
      const info = await stat(row.path).catch(() => undefined)
      if (!info?.isFile()) throw new HttpError(404, 'not_found', 'deliverable file is gone')
      const base = await projectDir(project.id)
      const safeName = safeFilename(row.name, 'deliverable')
      let target = path.join(base, safeName)
      for (let n = 2; await stat(target).then(() => true, () => false); n += 1) {
        target = path.join(base, safeName.replace(/(\.[^.]+)?$/, ` (${n})$1`))
      }
      await quota.reserve(project.owner_id, info.size)
      try {
        await writeFileAtomic(base, target, createReadStream(row.path), settings)
      } catch (error) {
        quota.settle(project.owner_id, info.size)
        throw error
      }
      quota.settle(project.owner_id, info.size)
      return reply.code(201).send({ path: path.basename(target), name: path.basename(target), size: info.size })
    },
  )
}
