import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { dedupeBubbles } from '../src/lib/bubbles'
import { historyRounds } from '../src/features/agents/history'
import type { Bubble } from '../src/features/agents/model'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100
const word = fc.constantFrom('a', 'b', 'c', 'd')

const page = (id: string): Bubble => ({ kind: 'page', page: { id, title: id, version: 1, kind: 'page' } })
const arbitrary: fc.Arbitrary<Bubble> = fc.oneof(
  word.map((text): Bubble => ({ kind: 'text', text })),
  word.map((text): Bubble => ({ kind: 'notice', text, refTaskId: null })),
  word.map((id): Bubble => page(id)),
  word.map((questionId): Bubble => ({ kind: 'ask', questionId, question: questionId })),
  word.map((path): Bubble => ({ kind: 'file', path, name: path, size: 0, mime: '' })),
  word.map((id): Bubble => ({ kind: 'deliverable', deliverable: { id, name: id, path: '', size: 0, mime: '' } })),
)

const key = (bubble: Bubble): string =>
  bubble.kind === 'text'
    ? `t:${bubble.text}`
    : bubble.kind === 'notice'
      ? `n:${bubble.text}`
      : bubble.kind === 'page'
        ? `p:${bubble.page.id}`
        : bubble.kind === 'ask'
          ? `a:${bubble.questionId}`
          : bubble.kind === 'owner_ask'
            ? `o:${bubble.requestId}`
            : bubble.kind === 'file'
            ? `f:${bubble.path}`
            : bubble.kind === 'image'
              ? `i:${bubble.imageId}`
              : `d:${bubble.deliverable.id}`

describe('history dedupe', () => {
  it('keeps the first of every identity and the original order', () => {
    fc.assert(
      fc.property(fc.array(arbitrary, { maxLength: 30 }), (bubbles) => {
        const out = dedupeBubbles(bubbles)
        expect(out.map(key)).toEqual([...new Set(bubbles.map(key))])
        expect(out.length).toBeLessThanOrEqual(bubbles.length)
        expect(dedupeBubbles(out)).toEqual(out)
      }),
      { numRuns: RUNS },
    )
  })

  it('a text and a notice with the same words are different bubbles', () => {
    const bubbles: Bubble[] = [
      { kind: 'text', text: '同一句' },
      { kind: 'notice', text: '同一句', refTaskId: 'x' },
    ]
    expect(dedupeBubbles(bubbles)).toHaveLength(2)
  })

  it('files and deliverables are distinct even with the same name', () => {
    const bubbles: Bubble[] = [
      { kind: 'file', path: 'a.txt', name: 'a.txt', size: 0, mime: '' },
      { kind: 'deliverable', deliverable: { id: 'a.txt', name: 'a.txt', path: '', size: 0, mime: '' } },
    ]
    expect(dedupeBubbles(bubbles)).toHaveLength(2)
  })
})

describe('quick replies', () => {
  it('expires every quick card except the newest round', () => {
    const round = (id: string, quick: boolean) => ({
      round: { id, status: 'done' as const, startedAt: '2026-12-07T00:00:00Z', finishedAt: null, summary: null },
      bubbles: [{ id: `b-${id}`, roundId: id, type: 'ask' as const, text: null, createdAt: '2026-12-07T00:00:00Z', ...(quick ? { card: { kind: 'quick', items: ['以后再说'] } } : {}) }],
    })
    const rounds = historyRounds([round('a', true), round('b', true)], undefined)
    expect(rounds.map((row) => row.bubbles[0]?.kind === 'ask' && row.bubbles[0].expired)).toEqual([true, undefined])
  })
})
