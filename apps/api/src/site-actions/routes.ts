import { createHash } from 'node:crypto'

import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { ZodTypeProvider } from 'fastify-type-provider-zod'
import { z } from 'zod'

import type { SessionUser } from '../auth.js'
import type { Db } from '../db.js'
import { ACTION_TAG, siteActionsDocument } from './openapi.js'
import { actionCost } from './pricing.js'
import type { CardService } from './cards.js'
import { HttpError } from '../tasks.js'

const ID = z.string().uuid()

const REPLAY_HEADERS = ['cookie', 'x-forwarded-proto', 'x-zing-edge', 'x-zing-source', 'x-real-ip', 'authorization', 'x-api-key'] as const

/** Owner-only card reads and decisions. Approval replays the frozen HTTP call. */
export async function registerCards(app: FastifyInstance, cards: CardService, requireUser: (request: FastifyRequest) => SessionUser, db: Db): Promise<void> {
  app.withTypeProvider<ZodTypeProvider>().get('/api/tasks/:id/cards', { schema: { params: z.object({ id: ID }) } }, async (request) => {
    const user = requireUser(request)
    const task = db.task(request.params.id)
    if (!task || task.user_id !== user.id) throw new HttpError(404, 'not_found', '对话不存在')
    return { cards: cards.list(user.id, request.params.id) }
  })

  app.withTypeProvider<ZodTypeProvider>().get('/api/cards/:id', { schema: { params: z.object({ id: ID }) } }, async (request) => {
    const user = requireUser(request)
    return cards.get(user.id, request.params.id)
  })

  app.withTypeProvider<ZodTypeProvider>().post('/api/cards/:id/approve', { schema: { params: z.object({ id: ID }) } }, async (request) => {
    const user = requireUser(request)
    const card = cards.get(user.id, request.params.id)
    if (card.kind !== 'site_action') throw new HttpError(409, 'conflict', '这张卡不是站内动作')
    const rebuilt = card.action.template.replace(/\{([^}]+)\}/g, (_whole, key: string) => encodeURIComponent(card.action.params[key] ?? ''))
    if (rebuilt !== card.action.path) throw new HttpError(409, 'conflict', '卡片路径参数变了，重新发起')
    const operation = (siteActionsDocument(app) as unknown as { paths: Record<string, Record<string, { tags?: string[] }>> }).paths[card.action.template]?.[card.action.method.toLowerCase()]
    if (!operation?.tags?.includes(ACTION_TAG)) throw new HttpError(409, 'conflict', '这个动作已经不在清单里')
    const fingerprint = createHash('sha256').update(JSON.stringify([card.action.method, card.action.template, card.action.path, card.action.params, card.action.body, card.action.costCredits])).digest('hex')
    if (fingerprint !== card.action.fingerprint) throw new HttpError(409, 'conflict', '卡片参数变了，重新发起')
    const actual = actionCost(db, card.action.path, card.action.body)
    if (actual !== card.action.costCredits) throw new HttpError(409, 'price_changed', '价格变了，重新发起')

    const { row, claimed } = cards.claim(user.id, card.id, 'approved')
    if (!claimed) {
      if (row.status === 'done') return { card: cards.get(user.id, card.id) }
      throw new HttpError(409, 'conflict', '这张卡已经处理过了')
    }
    try {
      const headers: Record<string, string> = {}
      for (const name of REPLAY_HEADERS) {
        const value = request.headers[name]
        if (typeof value === 'string') headers[name] = value
      }
      const reply = await app.inject({
        method: card.action.method,
        url: card.action.path,
        headers,
        ...(card.action.body === undefined ? {} : { payload: card.action.body as Record<string, unknown> }),
      })
      let body: unknown = null
      try {
        body = reply.body === '' ? null : JSON.parse(reply.body)
      } catch {
        body = { text: reply.body }
      }
      if (reply.statusCode >= 400) {
        cards.fail(user.id, card.id, (body as { error?: { message?: string } })?.error?.message ?? '执行失败')
        return { card: cards.get(user.id, card.id), body }
      }
      return { card: cards.finish(user.id, card.id, body), body }
    } catch (failure) {
      cards.fail(user.id, card.id, failure instanceof Error ? failure.message : '执行失败')
      throw failure
    }
  })

  app.withTypeProvider<ZodTypeProvider>().post('/api/cards/:id/reject', { schema: { params: z.object({ id: ID }) } }, async (request) => {
    const user = requireUser(request)
    const { row, claimed } = cards.claim(user.id, request.params.id, 'rejected')
    if (!claimed && row.status !== 'rejected') throw new HttpError(409, 'conflict', '这张卡已经处理过了')
    return { card: cards.get(user.id, request.params.id), body: null }
  })
}
