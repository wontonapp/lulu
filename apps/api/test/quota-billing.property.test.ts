import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { billableTokens, pointsOf } from '../src/quota.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100
const tokens = fc.nat({ max: 100_000_000 })
const usage = fc.record({ input: tokens, cachedInput: tokens, output: tokens })

describe('billing only charges the uncached remainder', () => {
  it('no cache means plain input plus output', () => {
    expect(billableTokens({ input: 0, cachedInput: 0, output: 0 })).toBe(0)
    fc.assert(
      fc.property(tokens, tokens, (input, output) => {
        expect(billableTokens({ input, cachedInput: 0, output })).toBe(input + output)
      }),
      { numRuns: RUNS },
    )
  })

  it('a cache hit never costs more than input, and fully cached input bills a tenth', () => {
    fc.assert(
      fc.property(usage, ({ input, cachedInput, output }) => {
        const cached = Math.min(cachedInput, input)
        expect(billableTokens({ input, cachedInput, output })).toBeCloseTo(input + output - cached * 0.9, 6)
      }),
      { numRuns: RUNS },
    )
  })

  it('cachedInput above input clamps instead of inflating the bill', () => {
    fc.assert(
      fc.property(tokens, tokens, tokens, (input, extra, output) => {
        expect(billableTokens({ input, cachedInput: input + extra, output })).toBeCloseTo(input * 0.1 + output, 6)
      }),
      { numRuns: RUNS },
    )
  })

  it('more cached tokens never cost more, holding the other fields', () => {
    fc.assert(
      fc.property(tokens, tokens, tokens, (input, output, first) => {
        const second = Math.max(first, input + Math.floor(output / 2))
        expect(billableTokens({ input, cachedInput: second, output })).toBeLessThanOrEqual(
          billableTokens({ input, cachedInput: first, output }),
        )
      }),
      { numRuns: RUNS },
    )
  })
})

describe('points are whole, non-negative and monotone', () => {
  it('rounds up and only zero usage is free', () => {
    fc.assert(
      fc.property(usage, fc.integer({ min: 1_000, max: 10_000 }), (value, perPoint) => {
        const points = pointsOf(value, perPoint)
        expect(Number.isInteger(points)).toBe(true)
        expect(points).toBeGreaterThanOrEqual(Math.ceil(billableTokens(value) / perPoint))
        if (value.input + value.output === 0) expect(points).toBe(0)
        else expect(points).toBeGreaterThan(0)
      }),
      { numRuns: RUNS },
    )
  })

  it('adding output never lowers the points', () => {
    fc.assert(
      fc.property(usage, fc.nat({ max: 10_000 }), fc.integer({ min: 1_000, max: 10_000 }), (value, extra, perPoint) => {
        expect(pointsOf({ ...value, output: value.output + extra }, perPoint)).toBeGreaterThanOrEqual(pointsOf(value, perPoint))
      }),
      { numRuns: RUNS },
    )
  })
})
