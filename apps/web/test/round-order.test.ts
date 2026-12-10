import { describe, expect, it } from 'vitest'

import { orderRounds } from '../src/lib/round-order'

describe('ordering rounds in a live chat', () => {
  it('keeps a just-sent round at the bottom before its timestamp arrives', () => {
    const rounds = [
      { id: 'fresh', at: null, seq: 20 },
      { id: 'older', at: '2026-12-07T00:00:00.000Z', seq: 10 },
    ]
    expect(orderRounds(rounds).map((round) => round.id)).toEqual(['older', 'fresh'])
  })

  it('puts two pending rounds in the order they arrived', () => {
    const rounds = [
      { id: 'second', at: null, seq: 21 },
      { id: 'first', at: null, seq: 20 },
    ]
    expect(orderRounds(rounds).map((round) => round.id)).toEqual(['first', 'second'])
  })

  it('puts every pending round with a seq before one without', () => {
    const rounds = [
      { id: 'seq-20', at: null, seq: 20 },
      { id: 'no-seq', at: null, seq: null },
      { id: 'seq-10', at: null, seq: 10 },
    ]
    expect(orderRounds(rounds).map((round) => round.id)).toEqual(['seq-10', 'seq-20', 'no-seq'])
  })

  it('keeps a notice with its server time before a later sent round', () => {
    const rounds = [
      { id: 'sent-later', at: '2026-12-07T01:07:00.000Z', seq: 21 },
      { id: 'notice-earlier', at: '2026-12-07T01:06:00.000Z', seq: 20 },
    ]
    expect(orderRounds(rounds).map((round) => round.id)).toEqual(['notice-earlier', 'sent-later'])
  })

  it('keeps the table timestamp order for settled rounds', () => {
    const rounds = [
      { id: 'new', at: '2026-12-07T02:00:00.000Z', seq: 30 },
      { id: 'old', at: '2026-12-07T01:00:00.000Z', seq: 10 },
    ]
    expect(orderRounds(rounds).map((round) => round.id)).toEqual(['old', 'new'])
  })
})
