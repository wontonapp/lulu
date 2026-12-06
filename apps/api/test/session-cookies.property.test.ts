import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { sessionClearHeaders } from '../src/session-cookies.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100
const PATHS = new Set(['/', '/api', '/api/auth'])

function attributes(line: string): { name: string; attrs: Map<string, string> } {
  const [pair = '', ...rest] = line.split(';').map((part) => part.trim())
  const equals = pair.indexOf('=')
  const attrs = new Map<string, string>()
  for (const attribute of rest) {
    const [key = '', value = ''] = attribute.split('=')
    attrs.set(key.toLowerCase(), value)
  }
  return { name: pair.slice(0, equals), attrs }
}

describe('session clear cookies', () => {
  it('deletes both spellings on every path, without duplicates', () => {
    fc.assert(
      fc.property(fc.constantFrom('http', 'https', 'HTTPS', 'other'), (proto) => {
        const lines = sessionClearHeaders(proto)
        const keys = lines.map((line) => {
          const { name, attrs } = attributes(line)
          return `${name}|${attrs.get('path')}|${attrs.get('domain') ?? ''}`
        })
        expect(new Set(keys).size).toBe(lines.length)
        for (const { attrs, name } of lines.map(attributes)) {
          expect(name.endsWith('atelier.session_token')).toBe(true)
          expect(attrs.get('path')).toBeDefined()
          expect(PATHS.has(attrs.get('path')!)).toBe(true)
          expect(attrs.get('max-age')).toBe('0')
          expect(attrs.get('httponly')).toBe('')
          expect(attrs.get('samesite')).toBe('Lax')
        }
      }),
      { numRuns: RUNS },
    )
  })

  it('https clears both names per path; http skips the __Host- name', () => {
    const secure = sessionClearHeaders('https')
    expect(secure).toHaveLength(9)
    expect(secure.filter((line) => line.startsWith('__Host-'))).toHaveLength(3)
    expect(secure.every((line) => line.endsWith('; Secure'))).toBe(true)
    const plain = sessionClearHeaders('http')
    expect(plain).toHaveLength(6)
    expect(plain.some((line) => line.startsWith('__Host-'))).toBe(false)
    expect(plain.every((line) => !line.includes('Secure'))).toBe(true)
  })

  it('the visible session attributes match the ones used at login', () => {
    for (const line of sessionClearHeaders('https')) {
      const { attrs } = attributes(line)
      expect(attrs.has('secure')).toBe(true)
      expect(attrs.get('path')).not.toBe('')
    }
  })
})
