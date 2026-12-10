import { describe, expect, it, vi } from 'vitest'

const dns = vi.hoisted(() => ({ answers: [] as { address: string; family: number }[], fail: false }))
vi.mock('node:dns/promises', () => ({
  lookup: async () => {
    if (dns.fail) throw new Error('ENOTFOUND')
    return dns.answers
  },
}))

import { resolveMailTarget, tlsName } from '../src/connectors/email.js'

describe('mail host checking', () => {
  it('keeps every validated public answer', async () => {
    dns.fail = false
    dns.answers = [
      { address: '2606:4700:4700::1111', family: 6 },
      { address: '93.184.216.34', family: 4 },
    ]
    await expect(resolveMailTarget('imap.example.com', 993)).resolves.toEqual([
      { address: '2606:4700:4700::1111', family: 6 },
      { address: '93.184.216.34', family: 4 },
    ])
  })

  it('refuses LAN, loopback and metadata answers', async () => {
    dns.fail = false
    for (const address of ['10.1.2.3', '192.168.1.9', '127.0.0.1', '169.254.169.254', '::1']) {
      dns.answers = [{ address, family: address.includes(':') ? 6 : 4 }]
      await expect(resolveMailTarget('mail.internal', 993)).rejects.toMatchObject({ category: 'egress_blocked' })
    }
  })

  it('refuses a literal loopback host', async () => {
    dns.fail = true
    await expect(resolveMailTarget('127.0.0.1', 25)).rejects.toMatchObject({ category: 'egress_blocked' })
  })

  it('does not fall back for a domain that does not resolve', async () => {
    dns.fail = true
    await expect(resolveMailTarget('nope.invalid', 993)).rejects.toMatchObject({ category: 'connect_failed' })
  })
})

describe('TLS server name', () => {
  it('sends SNI for names only, never for IP literals', () => {
    expect(tlsName('imap.example.com')).toBe('imap.example.com')
    expect(tlsName('93.184.216.34')).toBeUndefined()
    expect(tlsName('[2606:4700:4700::1111]')).toBeUndefined()
  })
})
