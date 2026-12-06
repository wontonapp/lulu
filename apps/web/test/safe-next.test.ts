// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'

import { safeNext } from '../src/lib/safe-next'

const here = new URL('https://zing.atelier.test/login')

describe('safeNext', () => {
  it('keeps same-origin paths with query and hash', () => {
    expect(safeNext('/t/123?x=1#y', here)).toBe('/t/123?x=1#y')
    expect(safeNext('/share/abc', here)).toBe('/share/abc')
  })

  it('falls back to / for script and foreign targets', () => {
    for (const raw of ['javascript:document.title="x"', 'data:text/html,x', 'https://evil.example/x', '//evil.example/x']) {
      expect(safeNext(raw, here), raw).toBe('/')
    }
  })

  it('handles backslash and encoded variants', () => {
    expect(safeNext('/\\evil.example', here)).toBe('/')
    expect(safeNext('\\/evil.example', here)).toBe('/')
    // Encoded slashes keep the request same-origin, so they stay a path.
    expect(safeNext('%2F%2Fevil.example', here)).toBe('/%2F%2Fevil.example')
    expect(safeNext('/%2Fevil.example', here)).toBe('/%2Fevil.example')
    expect(safeNext(' /t/9 ', here)).toBe('/t/9')
  })

  it('collapses dot-segment double slashes to a single leading slash', () => {
    expect(safeNext('/..//evil.example/x', here)).toBe('/evil.example/x')
    expect(safeNext('/.//x', here)).toBe('/x')
  })

  it('rejects an empty value', () => {
    expect(safeNext('', here)).toBe('/')
    expect(safeNext(null, here)).toBe('/')
  })
})
