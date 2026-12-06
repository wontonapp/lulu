import type { FastifyPluginAsync, FastifyRequest } from 'fastify'

import type { SessionUser } from '../auth.js'
import type { Db } from '../db.js'
import { HttpError } from '../tasks.js'
import type { OrderRow } from './types.js'

export interface AdminAuditOptions {
  db: Db
  resolveUser: (request: FastifyRequest) => SessionUser | null
}

const STATUSES = ['drafting', 'review', 'minted', 'abandoned']

/**
 * What the minting agent actually did, for admins: the order list and each
 * order's steps plus its jobs (backend, duration, verdict). Source columns are
 * the ones A33 records; nothing is derived beyond labels.
 */
export const adminAuditRoutes: FastifyPluginAsync<AdminAuditOptions> = async (app, options) => {
  const admin = (request: FastifyRequest): SessionUser => {
    const found = options.resolveUser(request)
    if (!found) throw new HttpError(401, 'unauthorized', '登录后才能用')
    if (found.role !== 'admin') throw new HttpError(403, 'forbidden', '管理员才行')
    return found
  }

  app.get<{ Querystring: { q?: string; status?: string; limit?: string } }>('/mint/admin/orders', async (request) => {
    admin(request)
    const where: string[] = []
    const values: string[] = []
    const q = request.query.q?.trim()
    if (q) {
      where.push('(mint_orders.id LIKE ? OR users.username LIKE ? OR mint_orders.request LIKE ?)')
      values.push(`%${q}%`, `%${q}%`, `%${q}%`)
    }
    if (request.query.status !== undefined) {
      if (!STATUSES.includes(request.query.status)) throw new HttpError(400, 'invalid_input', 'status 不认识')
      where.push('mint_orders.status = ?')
      values.push(request.query.status)
    }
    const limit = Math.min(Math.max(Number(request.query.limit ?? 50) || 50, 1), 200)
    const clause = where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`
    const rows = options.db.raw
      .prepare(
        `SELECT mint_orders.*, users.username FROM mint_orders LEFT JOIN users ON users.id = mint_orders.user_id
         ${clause} ORDER BY mint_orders.created_at DESC LIMIT ?`,
      )
      .all(...values, limit) as unknown as (OrderRow & { username: string | null })[]
    return {
      orders: rows.map((row) => ({
        id: row.id,
        userId: row.user_id,
        username: row.username,
        kind: row.kind,
        request: JSON.parse(row.request) as unknown,
        summary: row.summary,
        status: row.status,
        attempts: row.attempts,
        definitionId: row.definition_id,
        deadlineAt: new Date(row.deadline_at).toISOString(),
        createdAt: new Date(row.created_at).toISOString(),
        error: (options.db.raw
          .prepare('SELECT error FROM mint_attempts WHERE order_id = ? ORDER BY created_at DESC LIMIT 1')
          .get(row.id) as { error: string | null } | undefined)?.error ?? null,
      })),
    }
  })

  app.get<{ Params: { id: string } }>('/mint/admin/orders/:id/steps', async (request) => {
    admin(request)
    const order = options.db.raw.prepare('SELECT id FROM mint_orders WHERE id = ?').get(request.params.id)
    if (!order) throw new HttpError(404, 'not_found', '铸造单不存在')
    const steps = options.db.raw
      .prepare('SELECT seq, step, input, output, created_at FROM mint_order_steps WHERE order_id = ? ORDER BY seq')
      .all(request.params.id) as unknown as { seq: number; step: string; input: string; output: string; created_at: number }[]
    const jobs = options.db.raw
      .prepare(
        `SELECT action_name, state, backend_id, error_category, error, created_at, started_at, finished_at FROM gen_jobs
         WHERE order_id = ? ORDER BY created_at, action_index`,
      )
      .all(request.params.id) as unknown as {
      action_name: string
      state: string
      backend_id: string | null
      error_category: string | null
      error: string | null
      created_at: number
      started_at: number | null
      finished_at: number | null
    }[]
    return {
      steps: steps.map((step) => ({
        seq: step.seq,
        step: step.step,
        input: step.input === null ? null : (JSON.parse(step.input) as unknown),
        output: step.output === null ? null : (JSON.parse(step.output) as unknown),
        at: new Date(step.created_at).toISOString(),
      })),
      jobs: jobs.map((job) => ({
        action: job.action_name,
        state: job.state,
        backend: job.backend_id,
        errorCategory: job.error_category,
        error: job.error,
        durationMs: job.started_at === null ? null : (job.finished_at ?? job.created_at) - job.started_at,
        at: new Date(job.created_at).toISOString(),
      })),
    }
  })
}
