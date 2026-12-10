import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { parsePick, picksBlock, splitPicks, type PreviewPick } from '../src/lib/pick'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100

/** Text that means something to the block regex, the JSON or the old line format. */
const RISKY = ['</zing-picks>', '<zing-picks>', '<', '>', '"', "'", '\\', '\n', '\r', '\u2028', '&', '页面', '🙂', '/', ' ']

const risky = (max: number) =>
  fc.array(fc.constantFrom(...RISKY), { maxLength: 8 }).map((parts) => parts.join('').slice(0, max))

const pickArbitrary: fc.Arbitrary<PreviewPick> = fc.record({
  pageId: risky(64),
  path: risky(300),
  selector: risky(500),
  tag: fc.stringMatching(/^[a-z][a-z0-9-]{0,20}$/),
  id: risky(200),
  classes: fc.array(risky(80), { maxLength: 20 }),
  text: risky(200),
  html: risky(2_048),
  truncated: fc.boolean(),
  rect: fc.record({
    x: fc.nat({ max: 100_000 }),
    y: fc.nat({ max: 100_000 }),
    width: fc.nat({ max: 100_000 }),
    height: fc.nat({ max: 100_000 }),
  }),
  viewport: fc.record({ width: fc.nat({ max: 100_000 }), height: fc.nat({ max: 100_000 }) }),
})

const blockArbitrary = fc.array(pickArbitrary, { maxLength: 5 })

describe('pick block is a closed envelope', () => {
  it('keeps one closing tag whatever the pick fields contain', () => {
    fc.assert(
      fc.property(blockArbitrary, (picks) => {
        const message = `看看这个\n\n${picksBlock(picks)}`
        expect(message.match(/<\/zing-picks>/g)).toHaveLength(1)
        expect(message.startsWith('<zing-picks>', message.indexOf('\n\n') + 2)).toBe(true)
      }),
      { numRuns: RUNS },
    )
  })

  it('round-trips every field through splitPicks', () => {
    fc.assert(
      fc.property(blockArbitrary, (picks) => {
        const parsed = splitPicks(`prefix\n\n${picksBlock(picks)}`)
        expect(parsed.text).toBe('prefix')
        expect(parsed.picks).toHaveLength(picks.length)
        for (const [index, pick] of picks.entries()) {
          expect(parsed.picks[index]).toEqual(pick)
          expect(parsePick(pick)).toEqual(pick)
        }
      }),
      { numRuns: RUNS },
    )
  })

  it('survives several blocks and a message that only looks like a block', () => {
    fc.assert(
      fc.property(blockArbitrary, blockArbitrary, (first, second) => {
        const parsed = splitPicks(`开头 </zing-picks> 结尾\n\n${picksBlock([...first, ...second].slice(0, 5))}`)
        expect(parsed.picks).toHaveLength(Math.min(first.length + second.length, 5))
        expect(parsed.text).toBe('开头 </zing-picks> 结尾')
      }),
      { numRuns: RUNS },
    )
  })
})
