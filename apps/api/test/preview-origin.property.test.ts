import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { previewOrigin } from '../src/preview-origin.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100

const sources = {
  parents: [
    { parent: new URL('http://zing.example'), preview: 'http://page.example', public: false },
    { parent: new URL('https://zing.example'), preview: 'https://page.example', public: false },
    { parent: new URL('http://lan.zing.example'), preview: 'http://page.lan.example', public: true },
  ],
  patterns: [{ suffix: '.dyn.example', preview: 'https://dyn-page.example' }],
}

const label = fc.stringMatching(/^[a-z][a-z0-9-]{0,12}$/)

describe('preview origin comes from the declared table only', () => {
  it('treats invalid IDN labels as no match', () => {
    for (const host of ['xn--', 'a-', 'xn--:8888']) expect(previewOrigin('https', host, sources)).toBeUndefined()
  })

  it('matches a declared entry regardless of case, with its own scheme and default port', () => {
    fc.assert(
      fc.property(fc.boolean(), (upper) => {
        const host = upper ? 'ZING.EXAMPLE' : 'zing.example'
        expect(previewOrigin('http', host, sources)).toBe('http://page.example')
        expect(previewOrigin('http', `${host}:80`, sources)).toBe('http://page.example')
        expect(previewOrigin('http', `${host}:8080`, sources)).toBeUndefined()
      }),
      { numRuns: RUNS },
    )
  })

  it('separates two ports on one hostname', () => {
    const split = {
      parents: [
        { parent: new URL('https://app.example:8888'), preview: 'https://app.example:8889', public: true },
        { parent: new URL('https://app.example:8889'), preview: 'https://app.example:8889', public: true },
        { parent: new URL('https://app.example'), preview: 'https://preview.example', public: true },
      ],
      patterns: [],
    }
    expect(previewOrigin('https', 'app.example:8888', split)).toBe('https://app.example:8889')
    expect(previewOrigin('https', 'app.example:8889', split)).toBe('https://app.example:8889')
    expect(previewOrigin('https', 'app.example:9999', split)).toBeUndefined()
  })

  it('never crosses schemes', () => {
    expect(previewOrigin('https', 'zing.example', sources)).toBe('https://page.example')
    expect(previewOrigin('http', 'zing.example', sources)).toBe('http://page.example')
    expect(previewOrigin('http', 'lan.zing.example', sources)).toBe('http://page.lan.example')
  })

  it('wildcard entries need a real label, not the bare suffix', () => {
    fc.assert(
      fc.property(label, (one) => {
        let valid = true
        try { new URL(`https://${one}.dyn.example`) } catch { valid = false }
        expect(previewOrigin('https', `${one}.dyn.example`, sources)).toBe(valid ? 'https://dyn-page.example' : undefined)
      }),
      { numRuns: RUNS },
    )
    expect(previewOrigin('https', 'dyn.example', sources)).toBeUndefined()
    expect(previewOrigin('https', 'dyn.example.', sources)).toBeUndefined()
  })

  it('unknown or lookalike hosts fall through', () => {
    for (const host of ['evil.example', 'zing.example.evil', 'xdyn.example']) {
      expect(previewOrigin('http', host, sources)).toBeUndefined()
    }

    expect(previewOrigin('http', 'lan.zing.example.', sources)).toBe('http://page.lan.example')
    expect(previewOrigin('https', 'x.dyn.example.', sources)).toBe('https://dyn-page.example')
  })

  it('public entries are invisible while the box is local-only', () => {
    expect(previewOrigin('http', 'lan.zing.example', sources, true)).toBe('http://page.lan.example')
    expect(previewOrigin('http', 'lan.zing.example', sources, false)).toBeUndefined()
    expect(previewOrigin('http', 'zing.example', sources, false)).toBe('http://page.example')
    expect(previewOrigin('https', 'x.dyn.example', sources, false)).toBeUndefined()
  })
})
