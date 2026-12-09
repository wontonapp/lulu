import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { relativeInside, segments } from '../src/safe.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100
const name = fc.stringMatching(/^[a-z][a-z0-9._-]{0,12}$/)

describe('safe relative segments', () => {
  it('splits normal paths and strips leading slashes', () => {
    fc.assert(
      fc.property(fc.array(name, { minLength: 1, maxLength: 5 }), (parts) => {
        const joined = parts.join('/')
        expect(segments(joined)).toEqual(parts)
        expect(segments(`/${joined}`)).toEqual(parts)
        expect(segments(`//${joined}`)).toEqual(parts)
      }),
      { numRuns: RUNS },
    )
  })

  it('rejects empty, dot, dot-dot, backslash and NUL segments', () => {
    for (const raw of ['a//b', 'a/./b', 'a/../b', '..', '.', 'a\\b', 'a\0b']) {
      expect(() => segments(raw), JSON.stringify(raw)).toThrow()
    }
  })

  it('the empty path has no segments', () => {
    expect(segments('')).toEqual([])
    expect(segments('/')).toEqual([])
  })
})

describe('relativeInside', () => {
  it('returns the relative path only below the base', () => {
    fc.assert(
      fc.property(fc.array(name, { minLength: 1, maxLength: 4 }), (parts) => {
        expect(relativeInside('/base', `/base/${parts.join('/')}`)).toBe(parts.join('/'))
        expect(relativeInside('/base', '/other/x')).toBeNull()
      }),
      { numRuns: RUNS },
    )
    expect(relativeInside('/base', '/base')).toBeNull()
    expect(relativeInside('/base', '/based/x')).toBeNull()
    expect(relativeInside('/base', '/base/..notes.txt')).toBe('..notes.txt')
    expect(relativeInside('/base', '/base/..')).toBeNull()
  })
})
