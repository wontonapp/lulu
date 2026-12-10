import { describe, expect, it } from 'vitest'

import { foldAgentEvents } from '../src/features/agents/view'
import { orderRounds } from '../src/lib/round-order'
import type { WireEvent } from '../src/lib/task-view'

let seq = 0
const ev = (kind: string, ts: string, payload: Record<string, unknown>): WireEvent => ({ seq: ++seq, ts, kind, payload: { taskId: 't1', ...payload } })

describe('live agent rounds', () => {
  it('stamps a notice that arrives without a start event', () => {
    const at = '2026-12-07T01:06:00.000Z'
    const view = foldAgentEvents([ev('task.notice', at, { roundId: 'r1', text: '临时会话回来了' })])
    expect(view.rounds.find((round) => round.id === 'r1')?.at).toBe(at)
  })

  it('stamps a started round that has no user message yet', () => {
    const at = '2026-12-07T01:07:00.000Z'
    const view = foldAgentEvents([ev('round.started', at, { roundId: 'r2' })])
    expect(view.rounds.find((round) => round.id === 'r2')?.at).toBe(at)
  })

  // A round born from one of these alone (no round.started) must still carry its
  // own time, or the main conversation sorts it below every dated round.
  const lone: Array<[string, Record<string, unknown>]> = [
    ['message.bubble', { messageId: 'b1', type: 'text', text: '提醒' }],
    ['ask.user', { questionId: 'q1', question: '可以吗', messageId: 'b2' }],
    ['deliverable.created', { deliverableId: 'd1', name: 'a.txt', path: 'a.txt', size: 1, mime: 'text/plain' }],
    ['preview.ready', { pageId: 'p1', url: '/p', path: '/index.html', expiresAt: 1 }],
    ['image.pending', { imageId: 'i1', prompt: 'x', count: 1 }],
    ['round.finished', { tools: 0 }],
  ]
  it.each(lone)('stamps a round that only a %s event created', (kind, payload) => {
    const at = '2026-12-06T08:00:00.000Z'
    const view = foldAgentEvents([ev(kind, at, { roundId: 'old', ...payload })])
    expect(view.rounds.find((round) => round.id === 'old')?.at).toBe(at)
  })

  it('does not overwrite a time the round already has', () => {
    const view = foldAgentEvents([
      ev('round.started', '2026-12-06T08:00:00.000Z', { roundId: 'r' }),
      ev('message.bubble', '2026-12-06T09:00:00.000Z', { roundId: 'r', messageId: 'b', type: 'text', text: 'x' }),
    ])
    expect(view.rounds[0]?.at).toBe('2026-12-06T08:00:00.000Z')
  })

  it('keeps yesterday\'s notice above today\'s reply', () => {
    const view = foldAgentEvents([ev('message.bubble', '2026-12-06T08:00:00.000Z', { roundId: 'old', messageId: 'b1', type: 'text', text: '提醒' })])
    const today = { id: 'new', at: '2026-12-07T08:00:00.000Z' }
    const rounds = [today, ...view.rounds.map((round) => ({ id: round.id, at: round.at ?? round.user?.at ?? null }))]
    expect(orderRounds(rounds).map((round) => round.id)).toEqual(['old', 'new'])
  })
})
