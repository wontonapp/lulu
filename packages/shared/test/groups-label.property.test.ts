import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { agentLabel } from '../src/groups.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100

describe('agent labels', () => {
  it('always ends in 的 噜噜 and trims the owner name', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 30 }), (name) => {
        const label = agentLabel(name)
        expect(/的 ?噜噜$/.test(label)).toBe(true)
        expect(label.startsWith(' ')).toBe(false)
        expect(label).toBe(agentLabel(name))
      }),
      { numRuns: RUNS },
    )
  })

  it('adds the readable space only after a Latin or digit tail', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[A-Za-z0-9]{1,10}$/), (name) => {
        expect(agentLabel(` ${name} `)).toBe(`${name} 的噜噜`)
      }),
      { numRuns: RUNS },
    )
    expect(agentLabel('小明')).toBe('小明的噜噜')
    expect(agentLabel('小明2')).toBe('小明2 的噜噜')
  })
})
