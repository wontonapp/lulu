import { createHmac, timingSafeEqual } from 'node:crypto'

import { StorageError, cleanId, cleanRel } from './layout.js'

export interface SharePayload {
  userId: string
  taskId: string
  path: string
  expiresAt: number
}

function sign(secret: string, body: string): string {
  return createHmac('sha256', secret).update(`share\n${body}`).digest('base64url')
}

/**
 * Stateless read-only link: the token carries the task, path and expiry and is
 * HMAC-signed, but opening it still requires a login of the owning user.
 */
export function mintShare(secret: string, payload: SharePayload): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${body}.${sign(secret, body)}`
}

export function verifyShare(secret: string, token: string): SharePayload {
  const dot = token.lastIndexOf('.')
  if (dot <= 0) throw new StorageError('invalid_input', 'malformed share token')
  const body = token.slice(0, dot)
  const given = Buffer.from(token.slice(dot + 1))
  const expected = Buffer.from(sign(secret, body))
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    throw new StorageError('forbidden', 'share token signature does not match')
  }
  let parsed: SharePayload
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString()) as SharePayload
  } catch {
    throw new StorageError('invalid_input', 'share token payload is not JSON')
  }
  if (parsed.expiresAt < Date.now()) throw new StorageError('forbidden', 'share link expired')
  return {
    userId: cleanId(parsed.userId, 'userId'),
    taskId: cleanId(parsed.taskId, 'taskId'),
    path: cleanRel(parsed.path),
    expiresAt: parsed.expiresAt,
  }
}
