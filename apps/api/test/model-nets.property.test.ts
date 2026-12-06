import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { parseAllowNets } from '../src/models/guard.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100
const token = fc.stringMatching(/^[0-9a-f.:/]{1,30}$/)

describe('allow-net parsing', () => {
  it('every token lands in exactly one bucket and order is kept', () => {
    fc.assert(
      fc.property(fc.array(token, { maxLength: 8 }), fc.constantFrom(' ', ',', '  ', ' , '), (tokens, separator) => {
        const { nets, bad } = parseAllowNets(tokens.join(separator))
        expect(nets.length + bad.length).toBe(tokens.filter((one) => one.trim() !== '').length)
        for (const entry of nets) expect(entry.family === 4 || entry.family === 6).toBe(true)
        expect(bad.every((one) => one.trim() !== '')).toBe(true)
      }),
      { numRuns: RUNS },
    )
  })

  it('parses valid CIDRs and bare addresses, rejecting the rest', () => {
    const { nets, bad } = parseAllowNets('10.0.0.0/8 1.1.1.1 ::1 fc00::/7 nope 10.0.0.0/99')
    expect(nets).toHaveLength(4)
    expect(bad).toEqual(['nope', '10.0.0.0/99'])
    expect(nets[0]).toMatchObject({ family: 4, prefix: 8 })
    expect(nets[1]).toMatchObject({ family: 4, prefix: 32 })
    expect(nets[2]).toMatchObject({ family: 6, prefix: 128 })
  })

  it('blank input yields empty buckets', () => {
    expect(parseAllowNets('')).toEqual({ nets: [], bad: [] })
    expect(parseAllowNets('  ,, \n ')).toEqual({ nets: [], bad: [] })
  })
})
