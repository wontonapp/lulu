import fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ApiConfig } from '../src/config.js'
import { DirectAccess } from '../src/direct.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100
const make = (secret = 'ticket-secret') => new DirectAccess({ sessionSecret: secret } as ApiConfig)
const text = fc.stringMatching(/^[A-Za-z0-9:_-]{1,24}$/)

afterEach(() => {
  vi.useRealTimers()
})

describe('direct tickets', () => {
  it('round-trip the exact identity, session and scope', () => {
    const access = make()
    fc.assert(
      fc.property(text, text, fc.constantFrom('task:t1', 'user:u1', 'page:p1'), (userId, sessionId, scope) => {
        const { ticket, expiresAt } = access.ticket(userId, sessionId, scope)
        expect(access.verify(ticket)).toEqual({ userId, sessionId, scope, expiresAt: Date.parse(expiresAt) })
      }),
      { numRuns: RUNS },
    )
  })

  it('any single-character change invalidates the ticket', () => {
    const access = make()
    fc.assert(
      fc.property(text, fc.nat({ max: 100 }), fc.boolean(), (userId, position, macSide) => {
        const { ticket } = access.ticket(userId, 's1', 'task:t1')
        const dot = ticket.indexOf('.')
        const at = macSide ? dot + 1 + (position % (ticket.length - dot - 1)) : position % dot
        const replacement = ticket[at] === 'A' ? 'B' : 'A'
        const tampered = `${ticket.slice(0, at)}${replacement}${ticket.slice(at + 1)}`
        expect(access.verify(tampered)).toBeNull()
      }),
      { numRuns: RUNS },
    )
  })

  it('a different secret or a missing half does not verify', () => {
    const ticket = make().ticket('u1', 's1', 'task:t1').ticket
    expect(make('other').verify(ticket)).toBeNull()
    expect(make().verify(undefined)).toBeNull()
    expect(make().verify('')).toBeNull()
    expect(make().verify(ticket.split('.')[0])).toBeNull()
    expect(make().verify(`.${ticket.split('.')[1]}`)).toBeNull()
    expect(make().verify('not.base64')).toBeNull()
  })

  it('expires ten minutes after minting', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-06T00:00:00Z'))
    const access = make()
    const { ticket, expiresAt } = access.ticket('u1', 's1', 'task:t1')
    expect(Date.parse(expiresAt) - Date.now()).toBe(10 * 60_000)
    vi.setSystemTime(new Date('2026-12-06T00:09:59Z'))
    expect(access.verify(ticket)).not.toBeNull()
    vi.setSystemTime(new Date('2026-12-06T00:10:01Z'))
    expect(access.verify(ticket)).toBeNull()
  })

  it('never reuses the random nonce', () => {
    const access = make()
    const seen = new Set<string>()
    for (let index = 0; index < 50; index += 1) seen.add(access.ticket('u1', 's1', 'task:t1').ticket)
    expect(seen.size).toBe(50)
  })
})
