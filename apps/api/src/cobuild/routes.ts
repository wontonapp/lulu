import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { FastifyPluginAsync, FastifyRequest } from 'fastify'

import type { SessionUser } from '../auth.js'
import { HttpError } from '../tasks.js'

import type { Cobuild } from './service.js'

const run = promisify(execFile)

export interface CobuildRouteOptions {
  cobuild: Cobuild
  resolveUser: (request: FastifyRequest) => SessionUser | null
}

export const cobuildRoutes: FastifyPluginAsync<CobuildRouteOptions> = async (app, options) => {
  const user = (request: FastifyRequest): SessionUser => {
    const found = options.resolveUser(request)
    if (!found) throw new HttpError(401, 'unauthorized', '登录后才能看共建')
    return found
  }

  const admin = (request: FastifyRequest): SessionUser => {
    const found = user(request)
    if (found.role !== 'admin') throw new HttpError(403, 'forbidden', '管理员才行')
    return found
  }

  app.get('/cobuild', async (request) => {
    user(request)
    return { builds: options.cobuild.lobby() }
  })

  app.get<{ Params: { id: string } }>('/cobuild/:id', async (request) => {
    const me = user(request)
    return options.cobuild.detail(request.params.id, me.id, me.role === 'admin')
  })

  app.post('/admin/cobuild', async (request, reply) => {
    admin(request)
    const temp = path.join(process.env.TMPDIR ?? '/tmp', `cobuild-open-${randomUUID()}`)
    await mkdir(temp, { recursive: true })
    const fields: Record<string, string> = {}
    let tarPath = ''
    let cardsRaw = ''
    try {
      for await (const part of request.parts()) {
        if (part.type === 'file') {
          if (part.fieldname === 'template') {
            tarPath = path.join(temp, 'template.tar.gz')
            await pipeline(part.file, createWriteStream(tarPath))
          } else if (part.fieldname === 'cards') {
            cardsRaw = (await part.toBuffer()).toString('utf8')
          } else {
            part.file.resume()
          }
        } else {
          fields[part.fieldname] = String(part.value)
        }
      }
      if (!tarPath) throw new HttpError(400, 'invalid_input', '要传模板 tar.gz')
      if (cardsRaw === '') throw new HttpError(400, 'invalid_input', '要传 cards.json')
      if ((await stat(tarPath)).size > 40 * 1024 * 1024) throw new HttpError(400, 'too_large', '模板超过 40 MB')
      const list = await run('tar', ['-tvzf', tarPath], { maxBuffer: 8 * 1024 * 1024 })
      for (const entry of list.stdout.split('\n').filter(Boolean)) {
        const mode = entry.trim()[0] ?? ''
        const name = entry.split(/\s+/).slice(5).join(' ')
        if (!['-', 'd'].includes(mode)) throw new HttpError(400, 'invalid_input', `模板里有链接或特殊文件：${name}`)
        if (name.startsWith('/') || name.split('/').includes('..')) throw new HttpError(400, 'invalid_input', `模板路径不合法：${name}`)
      }
      const buildId = randomUUID()
      const template = options.cobuild.deps.storage.template(buildId)
      await mkdir(template, { recursive: true })
      await run('tar', ['-xzf', tarPath, '-C', template, '--no-same-owner'])
      const cards = JSON.parse(cardsRaw) as unknown
      const made = await options.cobuild.open({
        title: fields.title,
        brief: fields.brief,
        mode: fields.mode,
        durationMinutes: fields.durationMinutes,
        goalPoints: fields.goalPoints,
        groupId: fields.groupId,
        cards,
      }, buildId)
      return reply.code(201).send(made)
    } finally {
      await rm(temp, { recursive: true, force: true }).catch(() => undefined)
    }
  })

  app.post<{ Params: { id: string }; Body: Record<string, unknown> }>('/cobuild/:id/cards', async (request, reply) => {
    const me = user(request)
    return reply.code(201).send({ card: options.cobuild.propose(me, request.params.id, request.body ?? {}) })
  })

  app.post<{ Params: { id: string; cardId: string } }>('/cobuild/:id/cards/:cardId/like', async (request) => {
    const me = user(request)
    return options.cobuild.like(request.params.id, request.params.cardId, me.id)
  })

  app.get<{ Params: { cardId: string } }>('/cobuild/cards/:cardId/notes', async (request) => {
    user(request)
    return options.cobuild.notes(request.params.cardId)
  })

  app.post<{ Params: { id: string; cardId: string }; Body: { text?: unknown } }>('/cobuild/:id/cards/:cardId/notes', async (request, reply) => {
    const me = user(request)
    options.cobuild.note(request.params.id, request.params.cardId, me.id, request.body?.text)
    return reply.code(201).send({ ok: true })
  })

  app.post<{ Params: { id: string; cardId: string } }>('/cobuild/:id/cards/:cardId/claim', async (request, reply) => {
    const me = user(request)
    return reply.code(201).send(await options.cobuild.claim(me, request.params.id, request.params.cardId))
  })

  app.post<{ Params: { claimId: string } }>('/cobuild/claims/:claimId/release', async (request) => {
    const me = user(request)
    await options.cobuild.release(me.id, request.params.claimId, 'drop')
    return { released: true }
  })

  app.get<{ Params: { sid: string } }>('/cobuild/submissions/:sid', async (request) => {
    user(request)
    return { submission: options.cobuild.submission(request.params.sid), diff: await options.cobuild.submissionDiff(request.params.sid) }
  })

  app.post<{ Params: { sid: string }; Body: { note?: unknown } }>('/cobuild/submissions/:sid/report', async (request) => {
    const me = user(request)
    return options.cobuild.reportAbuse(me.id, request.params.sid, request.body?.note)
  })

  app.get<{ Params: { id: string } }>('/cobuild/:id/votes', async (request) => {
    const me = user(request)
    return { votes: options.cobuild.votes(request.params.id, me.id) }
  })

  app.get<{ Params: { vid: string } }>('/cobuild/votes/:vid', async (request) => {
    const me = user(request)
    return { vote: options.cobuild.vote(request.params.vid, me.id) }
  })

  app.post<{ Params: { vid: string }; Body: { optionId?: unknown } }>('/cobuild/votes/:vid/ballot', async (request) => {
    const me = user(request)
    options.cobuild.ballot(request.params.vid, me.id, request.body?.optionId)
    return { voted: true }
  })

  app.post<{ Params: { id: string } }>('/admin/cobuild/:id/open-check', async (request) => {
    admin(request)
    return options.cobuild.openCheckForBuild(request.params.id)
  })

  app.post<{ Params: { id: string }; Body: { taskId?: unknown; next?: unknown } }>('/cobuild/:id/next', async (request) => {
    const me = user(request)
    if (typeof request.body?.taskId !== 'string' || typeof request.body?.next !== 'string') throw new HttpError(400, 'invalid_input', '少 taskId 或 next')
    return options.cobuild.nextStep(request.params.id, request.body.taskId, request.body.next, me)
  })

  app.post<{ Params: { id: string }; Body: { reason?: unknown } }>('/admin/cobuild/:id/close', async (request) => {
    admin(request)
    await options.cobuild.close(request.params.id, typeof request.body?.reason === 'string' ? request.body.reason : '管理员收官')
    return { closed: true }
  })

  app.post<{ Params: { sid: string } }>('/admin/cobuild/submissions/:sid/merge', async (request) => {
    admin(request)
    return options.cobuild.merge(request.params.sid, '', '管理员合并')
  })

  app.post<{ Params: { mid: string }; Body: { reason?: unknown } }>('/admin/cobuild/merges/:mid/rollback', async (request) => {
    admin(request)
    return options.cobuild.rollback(request.params.mid, typeof request.body?.reason === 'string' ? request.body.reason : '管理员回滚')
  })

  app.post<{ Params: { aid: string }; Body: { restore?: unknown; note?: unknown } }>('/admin/cobuild/abuse/:aid/resolve', async (request) => {
    const me = admin(request)
    await options.cobuild.deps.abuse?.resolve(me.id, request.params.aid, request.body?.restore === true, request.body?.note)
    return { ok: true }
  })

  app.post<{ Body: { sideTaskId?: unknown; description?: unknown } }>('/cobuild/submissions', async (request, reply) => {
    const me = user(request)
    const taskId = typeof request.body?.sideTaskId === 'string' ? request.body.sideTaskId : ''
    if (taskId === '') throw new HttpError(400, 'invalid_input', '缺 sideTaskId')
    return reply.code(202).send(await options.cobuild.submit(me, taskId, { description: request.body?.description }))
  })
}
