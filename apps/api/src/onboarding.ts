import type { FastifyPluginAsync, FastifyRequest } from 'fastify'

import type { Analytics } from './analytics/service.js'
import type { SessionUser } from './auth.js'
import type { Db } from './db.js'
import { recommendedItems, skip as skipItem, save, items, needed, terminal } from './onboarding/checklist.js'
import { HttpError, type TaskManager } from './tasks.js'


export interface OnboardingOptions {
  db: Db
  analytics: Analytics
  tasks: TaskManager
  heartbeat: { wake(): void }
  resolveUser: (request: FastifyRequest) => SessionUser | null
}

export const onboardingRoutes: FastifyPluginAsync<OnboardingOptions> = async (app, options) => {
  const { db, analytics, tasks, heartbeat } = options
  const user = (request: FastifyRequest): SessionUser => {
    const found = options.resolveUser(request)
    if (!found) throw new HttpError(401, 'unauthorized', '登录后才能用')
    if (found.id === 'ops') throw new HttpError(400, 'invalid_input', '用普通账号走引导')
    return found
  }

  const view = (userId: string) => {
    const rows = items(db, userId)
    return {
      needed: needed(db, userId),
      items: rows.map((row) => ({
        key: row.key,
        state: row.done ? 'done' : row.skipped ? 'skipped' : row.asked > 0 ? 'asked' : 'open',
        asked: row.asked,
      })),
      quiet: db.onboarding(userId)?.quiet ?? '22:00-08:00',
      platforms: recommendedItems(db, userId),
    }
  }

  const ended = (userId: string): void => {
    analytics.track({ id: userId }, 'onboarding.step', { step: 'completed' })
    analytics.track({ id: userId }, 'onboarding.completed', {})
    heartbeat.wake()
  }

  app.get('/onboarding', async (request) => view(user(request).id))

  app.post('/onboarding/platforms/skip', async (request) => {
    const me = user(request)
    if (!needed(db, me.id)) throw new HttpError(409, 'conflict', '引导已经结束了')
    const row = items(db, me.id).find((item) => item.key === 'platforms')
    if (!row || terminal(row)) throw new HttpError(409, 'conflict', '没有在推荐平台')
    const result = skipItem(db, me.id, 'platforms')
    analytics.track(me, 'onboarding.step', { step: 'platforms_skipped' })
    if (result.finished) ended(me.id)
    await tasks.message(me, db.ensureMainTask(me.id).id, '先不连')
    return view(me.id)
  })

  app.post<{ Body: { key?: unknown } }>('/onboarding/skip', async (request) => {
    const me = user(request)
    if (!needed(db, me.id)) throw new HttpError(409, 'conflict', '引导已经结束了')
    const key = request.body?.key
    if (typeof key !== 'string' || !['name', 'occupation', 'need', 'platforms', 'quiet'].includes(key)) throw new HttpError(400, 'invalid_input', '给一项要跳过的 key')
    const row = items(db, me.id).find((item) => item.key === key)
    if (!row || terminal(row)) throw new HttpError(409, 'conflict', '这一项已经拿到了')
    const result = skipItem(db, me.id, key as never)
    analytics.track(me, 'onboarding.step', { step: 'skipped' })
    if (result.finished) ended(me.id)
    await tasks.message(me, db.ensureMainTask(me.id).id, key === 'quiet' ? '安静时段先按 22:00 到 08:00' : '以后再说')
    return view(me.id)
  })

  app.post<{ Body: { from?: unknown; to?: unknown } }>('/onboarding/quiet', async (request) => {
    const me = user(request)
    if (!needed(db, me.id)) throw new HttpError(409, 'conflict', '引导已经结束了')
    const from = typeof request.body?.from === 'string' ? request.body.from.trim() : ''
    const to = typeof request.body?.to === 'string' ? request.body.to.trim() : ''
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(from) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(to) || from === to) {
      throw new HttpError(400, 'invalid_input', '时间写成 HH:MM，起止不一样')
    }
    const row = items(db, me.id).find((item) => item.key === 'quiet')
    if (!row || terminal(row)) throw new HttpError(409, 'conflict', '安静时段已经定了')
    let result: ReturnType<typeof save>
    try {
      result = save(db, me.id, { quiet: `${from}-${to}` })
    } catch (error) {
      throw new HttpError(400, 'invalid_input', error instanceof Error ? error.message : '安静时段不对')
    }
    analytics.track(me, 'onboarding.step', { step: 'quiet_saved' })
    if (result.finished) ended(me.id)
    await tasks.message(me, db.ensureMainTask(me.id).id, `${from} 到 ${to} 就行`)
    return view(me.id)
  })
}
