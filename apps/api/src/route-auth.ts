import type { FastifyRequest } from 'fastify'

import type { SessionUser } from './auth.js'
import { HttpError } from './tasks.js'

/** The `user` / `member` / `admin` guards every route plugin used to repeat. */
export function authGuards(resolveUser: (request: FastifyRequest) => SessionUser | null) {
  const user = (request: FastifyRequest): SessionUser => {
    const found = resolveUser(request)
    if (!found) throw new HttpError(401, 'unauthorized', '登录后才能用')
    return found
  }
  const admin = (request: FastifyRequest): SessionUser => {
    const found = user(request)
    if (found.role !== 'admin') throw new HttpError(403, 'forbidden', '管理员才行')
    return found
  }
  return { user, member: user, admin }
}
