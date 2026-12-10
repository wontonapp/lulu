import { describe, expect, it } from 'vitest'

import { EVENT_KINDS, parseEvent, validatePayload, type EventKind, type EventPayloads } from '../src/events.js'

const base = { v: 2, id: 'e1', seq: 1, ts: new Date().toISOString() }
const payloads: { [K in EventKind]?: EventPayloads[K] } = {
  'cobuild.claim': { buildId: 'b', cardId: 'c', claimId: 'k', userId: 'u', agentName: '小白' },
  'cobuild.release': { buildId: 'b', cardId: 'c', claimId: 'k', userId: 'u', reason: 'drop' },
  'cobuild.submit': { buildId: 'b', submissionId: 's', cardId: 'c', userId: 'u' },
  'cobuild.check': { buildId: 'b', submissionId: 's', step: 'test', status: 'fail', detail: '1 failed' },
  'cobuild.preview': { buildId: 'b', submissionId: 's', url: 'http://x/p', expiresAt: 1, key: 'c-1' },
  'cobuild.review': { buildId: 'b', submissionId: 's', decision: 'merge' },
  'cobuild.merge': { buildId: 'b', submissionId: 's', mergeId: 'm', userId: 'u', agentName: '小白', summary: '加了兵升变', pageId: 'p', pageVersion: 3, url: 'http://x/p' },
  'cobuild.rollback': { buildId: 'b', mergeId: 'm', pageVersion: 4 },
  'cobuild.vote': { buildId: 'b', voteId: 'v', status: 'ballot', counts: [{ optionId: 'o1', count: 2 }] },
  'cobuild.health': { buildId: 'b', progress: 1, goal: 8 },
  'cobuild.card': { buildId: 'b', cardId: 'c', status: 'open', likes: 2 },
  'cobuild.card_note': { buildId: 'b', cardId: 'c', noteId: 'n' },
  'cobuild.card_update': { buildId: 'b', version: 2, chars: 1500 },
  'cobuild.hall': { buildId: 'b', summary: '在做国际象棋' },
  'cobuild.title': { buildId: 'b', userId: 'u', title: 'first', submissionId: 's' },
  'cobuild.report': { buildId: 'b', reportId: 'r', kind: 'battle' },
  'cobuild.model_use': { buildId: 'b', taskId: 't', role: 'review', providerName: 'p', model: 'm' },
  'cobuild.abuse': { buildId: 'b', submissionId: 's', status: 'reported' },
}

describe('cobuild events', () => {
  it('registers every kind', () => {
    for (const kind of Object.keys(payloads)) expect(EVENT_KINDS).toContain(kind)
  })

  for (const [kind, payload] of Object.entries(payloads)) {
    it(`accepts ${kind}`, () => {
      expect(validatePayload(kind as EventKind, payload)).toBeNull()
      const parsed = parseEvent({ ...base, kind, payload })
      expect(parsed.ok, parsed.ok ? '' : parsed.error).toBe(true)
    })
  }

  it('rejects a missing field and a bad enum', () => {
    expect(validatePayload('cobuild.claim', { cardId: 'c' })).toMatch(/buildId/)
    expect(validatePayload('cobuild.release', { ...payloads['cobuild.release'], reason: 'gone' })).toMatch(/reason/)
    expect(validatePayload('cobuild.health', { buildId: 'b', progress: '1', goal: 2 })).toMatch(/progress/)
    expect(parseEvent({ ...base, kind: 'cobuild.nope', payload: {} }).ok).toBe(false)
  })

  it('rejects malformed vote counts', () => {
    const bad = { buildId: 'b', voteId: 'v', status: 'ballot', counts: [{ optionId: 'o1', count: 'two' }] }
    expect(validatePayload('cobuild.vote', bad as unknown as EventPayloads['cobuild.vote'])).not.toBeNull()
  })
})