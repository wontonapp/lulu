import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { safeNext } from '../src/lib/safe-next'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100
const here = new URL('https://zing.example/login')

const PIECES = [
  '/',
  '//',
  '\\',
  '/\\',
  '\\/',
  'javascript:',
  'data:',
  'https://evil.example',
  '//evil.example',
  '%2F',
  '?a=1',
  '#h',
  '..',
  '.',
  'a',
  '页面',
  ' ',
  '\t',
  '\n',
  ':',
]

const raw = fc.array(fc.constantFrom(...PIECES), { maxLength: 8 }).map((parts) => parts.join(''))

describe('safeNext always yields a same-origin path', () => {
  it('starts with exactly one slash, keeps no backslash, stays on the origin', () => {
    fc.assert(
      fc.property(raw, (input) => {
        const next = safeNext(input, here)
        expect(next.startsWith('/')).toBe(true)
        expect(next.startsWith('//')).toBe(false)
        expect(new URL(next, here.origin).pathname).not.toContain('\\')
        expect(new URL(next, here.origin).origin).toBe(here.origin)
      }),
      { numRuns: RUNS },
    )
  })

  it('is idempotent and keeps genuine paths verbatim', () => {
    fc.assert(
      fc.property(raw, (input) => {
        const once = safeNext(input, here)
        expect(safeNext(once, here)).toBe(once)
      }),
      { numRuns: RUNS },
    )
    fc.assert(
      fc.property(fc.stringMatching(/^\/[a-z0-9_-][a-z0-9/_-]{0,40}$/), (path) => {
        expect(safeNext(path, here)).toBe(path)
      }),
      { numRuns: RUNS },
    )
  })

  it('never lets a foreign or script scheme through', () => {
    fc.assert(
      fc.property(fc.webUrl().filter((input) => new URL(input).origin !== here.origin), (input) => {
        expect(safeNext(input, here)).toBe('/')
      }),
      { numRuns: RUNS },
    )
  })
})
