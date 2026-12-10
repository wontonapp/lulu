import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { PUBLIC_CERT_WARN_DAYS, publicStatus } from '../src/public-cert.js'

const cert = path.join(import.meta.dirname, 'fixtures', 'echo-cert.pem')
const notAfter = Date.parse('2036-11-30T13:52:26Z')

const config = (overrides: { enabled?: boolean; creds?: boolean; certPath?: string; static?: boolean } = {}) => ({
  publicEnabled: overrides.enabled !== false,
  dnsCredPresent: overrides.creds !== false,
  echoCertPath: overrides.certPath ?? cert,
  publicCertStatic: overrides.static === true,
})

describe('public certificate status', () => {
  it('is off while the public entry is off, even with a certificate present', () => {
    expect(publicStatus(config({ enabled: false })).cert).toBe('off')
  })

  it('names the missing credential file when the public entry is on', () => {
    expect(publicStatus(config({ creds: false })).cert).toBe('no-credentials')
  })

  it('names an unissued certificate when credentials exist', () => {
    const status = publicStatus(config({ certPath: path.join(import.meta.dirname, 'fixtures', 'nope.pem') }))
    expect(status.cert).toBe('missing-cert')
    expect(status.days).toBeNull()
  })

  it('counts the days left', () => {
    const status = publicStatus(config(), notAfter - 100 * 86_400_000)
    expect(status.cert).toBe('ok')
    expect(status.days).toBe(100)
  })

  it('warns from the renewal threshold down', () => {
    const boundary = publicStatus(config(), notAfter - PUBLIC_CERT_WARN_DAYS * 86_400_000)
    expect(boundary.cert).toBe('expiring')
    expect(boundary.days).toBe(PUBLIC_CERT_WARN_DAYS)
  })

  it('does not ask for DNS credentials when the certificate is static', () => {
    const status = publicStatus(config({ creds: false, static: true }), notAfter - 10 * 86_400_000)
    expect(status.cert).toBe('expiring')
    expect(status.static).toBe(true)
  })

  it('names a missing static certificate', () => {
    const status = publicStatus(config({ creds: false, static: true, certPath: path.join(import.meta.dirname, 'fixtures', 'nope.pem') }))
    expect(status.cert).toBe('missing-cert')
    expect(status.static).toBe(true)
  })

  it('marks a certificate past notAfter as expired', () => {
    const status = publicStatus(config(), notAfter + 86_400_000)
    expect(status.cert).toBe('expired')
    expect(status.days).toBe(-1)
  })
})
