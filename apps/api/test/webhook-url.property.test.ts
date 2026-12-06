import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { parseWebhookUrl, WebhookError } from '../src/webhook.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100
const origin = fc.constantFrom('http://example.com', 'https://example.com', 'http://192.0.2.10:8030', 'https://[2001:db8::1]')
const path = fc.array(fc.stringMatching(/^[a-z0-9-]{1,12}$/), { maxLength: 3 }).map((parts) => (parts.length ? `/${parts.join('/')}` : ''))

describe('webhook URL parsing', () => {
  it('accepts http(s) and keeps path, port and query intact', () => {
    fc.assert(
      fc.property(origin, path, fc.stringMatching(/^[a-z]{1,8}=[a-z0-9]{0,8}$/), (base, suffix, pair) => {
        const url = parseWebhookUrl(`${base}${suffix}?${pair}`)
        expect(url.origin).toBe(base)
        expect(url.pathname).toBe(suffix || '/')
        expect(url.search).toBe(`?${pair}`)
      }),
      { numRuns: RUNS },
    )
  })

  it('only http and https get through; relative and script schemes do not', () => {
    for (const raw of ['ftp://example.com/x', 'javascript:alert(1)', 'data:text/plain,x', '/relative', 'example.com', '', '   ']) {
      expect(() => parseWebhookUrl(raw)).toThrow(WebhookError)
    }
    expect(parseWebhookUrl('  https://example.com/a  ').pathname).toBe('/a')
  })

  it('keeps credentials and accepts anything URL allows after the host', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[A-Za-z0-9_.-]{1,20}$/), fc.stringMatching(/^[A-Za-z0-9_.-]{1,20}$/), (user, secret) => {
        const url = parseWebhookUrl(`https://${user}:${secret}@example.com/x`)
        expect(url.username).toBe(user)
        expect(url.password).toBe(secret)
      }),
      { numRuns: RUNS },
    )
  })
})
