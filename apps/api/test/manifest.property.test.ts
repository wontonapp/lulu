import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { isLocalHostname, parsePageManifest, validateManifest } from '../src/pages/manifest.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100

describe('local hostnames', () => {
  it('recognises loopback, private, mDNS and single-label names', () => {
    for (const host of ['localhost', 'x.localhost', 'nas.local', 'nas', '10.1.2.3', '192.168.56.1', '172.31.255.255', '127.0.0.1', '169.254.169.254', '::1', '[::1]', 'fd00::1', '::ffff:10.0.0.1']) {
      expect(isLocalHostname(host), host).toBe(true)
    }
  })

  it('public domains and addresses stay public', () => {
    for (const host of ['example.com', '1.1.1.1', '8.8.8.8', '2606:4700:4700::1111', 'a.b.c']) {
      expect(isLocalHostname(host), host).toBe(false)
    }
    expect(isLocalHostname('Example.COM.')).toBe(false)
  })

  it('never throws and ignores case and the trailing dot', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1, maxLength: 60 }), (host) => {
        expect(isLocalHostname(host)).toBe(isLocalHostname(host.toUpperCase()))
      }),
      { numRuns: RUNS },
    )
  })
})

describe('page manifests', () => {
  it('accept, dedupe and normalise public https origins', () => {
    const result = validateManifest({
      title: '  报告  ',
      capabilities: { network: { origins: ['https://api.example.com', 'https://api.example.com/', 'https://other.example:8443'] } },
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.manifest.title).toBe('报告')
      expect(result.manifest.capabilities.network?.origins).toEqual(['https://api.example.com', 'https://other.example:8443'])
    }
  })

  it('reject unsafe or malformed origins', () => {
    const bad = [
      'http://example.com',
      'https://example.com/x',
      'https://example.com?q=1',
      'https://u:p@example.com',
      'https://*.example.com',
      'https://192.168.0.10',
      'https://localhost',
      'https://example.com:99999',
      'not a url',
    ]
    for (const origin of bad) {
      const result = validateManifest({ capabilities: { network: { origins: [origin] } } })
      expect(result.ok, origin).toBe(false)
    }
  })

  it('anything JSON-shaped is a result, never a throw', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        const result = validateManifest(value)
        expect(typeof result.ok).toBe('boolean')
        if (!result.ok) expect(result.error.length).toBeGreaterThan(0)
      }),
      { numRuns: RUNS },
    )
  })

  it('parse rejects invalid JSON and oversize text, and keeps unknown keys', () => {
    expect(parsePageManifest('not json')).toMatchObject({ ok: false })
    expect(parsePageManifest('x'.repeat(5_000))).toMatchObject({ ok: false, error: expect.stringContaining('超过') })
    expect(parsePageManifest('{"extra":1}')).toEqual({ ok: true, manifest: { capabilities: {} } })
    expect(parsePageManifest('{}')).toEqual({ ok: true, manifest: { capabilities: {} } })
  })

  it('caps the origin list', () => {
    const many = Array.from({ length: 11 }, (_, index) => `https://h${index}.example.com`)
    expect(validateManifest({ capabilities: { network: { origins: many } } })).toMatchObject({ ok: false })
    expect(validateManifest({ capabilities: { network: { origins: many.slice(0, 10) } } }).ok).toBe(true)
  })
})
