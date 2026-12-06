import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { isReservedName, RESERVED_NAME_HINT } from '../src/names.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100
const RESERVED = ['管理员', '管理', '系统', '官方', '客服', 'admin', 'root', 'system', 'official', 'support', '超管', '运营']
const FREE = ['小明', '王同学', '小黑', '群主小明', '小管家']
const NOISE = ['', ' ', '-', '.', '_', '·', '~', '🪄', '\t']

describe('reserved platform names', () => {
  it('case, width and punctuation cannot smuggle a reserved word through', () => {
    fc.assert(
      fc.property(fc.constantFrom(...RESERVED), fc.array(fc.constantFrom(...NOISE), { maxLength: 4 }), fc.nat({ max: 3 }), (word, padding, at) => {
        const decorated = [...padding.slice(0, at), word, ...padding.slice(at)].join('')
        expect(isReservedName(decorated), decorated).toBe(true)
        expect(isReservedName(word.toUpperCase())).toBe(true)
        expect(isReservedName(`  ${word}  `)).toBe(true)
      }),
      { numRuns: RUNS },
    )
  })

  it('full-width letters and traditional characters normalise too', () => {
    for (const name of ['ａｄｍｉｎ', 'ＡＤＭＩＮ', '管理員', '系統', '嚕嚕', 'LULU']) expect(isReservedName(name), name).toBe(true)
  })

  it('ordinary names stay available', () => {
    for (const name of FREE) expect(isReservedName(name), name).toBe(false)
    fc.assert(
      fc.property(fc.stringMatching(/^[a-z]{8,16}$/), (random) => {
        if (/admin|root|system|official|support/.test(random)) return
        expect(isReservedName(random)).toBe(false)
      }),
      { numRuns: RUNS },
    )
  })

  it('the hint is user-facing and mentions the reason', () => {
    expect(RESERVED_NAME_HINT).toContain('官方')
  })
})
