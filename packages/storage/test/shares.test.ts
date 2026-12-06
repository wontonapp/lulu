import { describe, expect, it } from 'vitest'

import { mintShare, verifyShare } from '../src/shares.js'

const secret = 'test-secret'

describe('share tokens', () => {
  it('round-trips the payload', () => {
    const token = mintShare(secret, { userId: 'u1', taskId: 't1', path: 'a/b.txt', expiresAt: Date.now() + 60_000 })
    expect(verifyShare(secret, token)).toEqual({
      userId: 'u1',
      taskId: 't1',
      path: 'a/b.txt',
      expiresAt: expect.any(Number),
    })
  })

  it('rejects a tampered payload', () => {
    const token = mintShare(secret, { userId: 'u1', taskId: 't1', path: 'a.txt', expiresAt: Date.now() + 60_000 })
    const [body, signature] = token.split('.')
    const forged = `${Buffer.from(JSON.stringify({ userId: 'u2', taskId: 't1', path: 'a.txt' })).toString('base64url')}.${signature}`
    expect(body).not.toBeUndefined()
    expect(() => verifyShare(secret, forged)).toThrow(/signature/)
    expect(() => verifyShare('another-secret', token)).toThrow(/signature/)
  })

  it('rejects expired links', () => {
    const token = mintShare(secret, { userId: 'u1', taskId: 't1', path: 'a.txt', expiresAt: Date.now() - 1 })
    expect(() => verifyShare(secret, token)).toThrow(/expired/)
  })

  it('rejects malformed tokens', () => {
    expect(() => verifyShare(secret, 'nonsense')).toThrow()
  })
})
