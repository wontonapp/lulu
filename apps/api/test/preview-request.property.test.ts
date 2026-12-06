import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import type { ApiConfig } from '../src/config.js'
import { previewOriginFor } from '../src/preview-request.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100
const config = { previewPublicTlsPort: 4443, previewHttpPort: 8080 } as ApiConfig
const label = fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/)

type Headers = Record<string, string | undefined>
const request = (headers: Headers) => ({ headers }) as Parameters<typeof previewOriginFor>[0]
const unknown = (host: string): string => `${host}.r34.test`

describe('preview origin for a request', () => {
  it('falls back to the request host on the port that matches the protocol', () => {
    fc.assert(
      fc.property(label, (one) => {
        const host = unknown(one)
        expect(previewOriginFor(request({ host }), config, true)).toBe(`http://${host}:8080`)
        expect(previewOriginFor(request({ host, 'x-forwarded-proto': 'https' }), config, true)).toBe(`https://${host}:4443`)
        expect(previewOriginFor(request({ host: `${host}:9999`, 'x-forwarded-proto': 'https' }), config, true)).toBe(`https://${host}:4443`)
      }),
      { numRuns: Math.max(5, Math.floor(RUNS / 4)) },
    )
  })

  it('only the first forwarded value counts', () => {
    fc.assert(
      fc.property(label, label, (one, proxy) => {
        const host = unknown(one)
        const headers = { host: 'direct.example', 'x-forwarded-host': `${host}, ${proxy}.proxy.test`, 'x-forwarded-proto': 'https, http' }
        expect(previewOriginFor(request(headers), config, true)).toBe(`https://${host}:4443`)
      }),
      { numRuns: Math.max(5, Math.floor(RUNS / 4)) },
    )
  })

  it('an IPv4 or bracketed IPv6 host keeps its brackets', () => {
    expect(previewOriginFor(request({ host: '192.0.2.20:3020' }), config, true)).toBe('http://192.0.2.20:8080')
    expect(previewOriginFor(request({ host: '[2001:db8::1]:3020' }), config, true)).toBe('http://[2001:db8::1]:8080')
    expect(previewOriginFor(request({ host: '[2001:db8::1]' }), config, true)).toBe('http://[2001:db8::1]:8080')
  })

  it('no host means no preview origin', () => {
    expect(previewOriginFor(request({}), config, true)).toBeUndefined()
    expect(previewOriginFor(request({ host: '' }), config, true)).toBeUndefined()
    expect(previewOriginFor(request({ 'x-forwarded-host': '' }), config, true)).toBeUndefined()
  })

  it('a declared entry wins over the fallback port', () => {
    expect(previewOriginFor(request({ host: '192.0.2.10:3020' }), config, true)).toBe('http://192.0.2.10:3027')
    expect(previewOriginFor(request({ host: '192.0.2.10', 'x-forwarded-proto': 'https' }), config, true)).toBe('https://192.0.2.10:3025')
    expect(previewOriginFor(request({ host: '192.0.2.10.:3020' }), config, true)).toBe('http://192.0.2.10:3027')
  })
})
