import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { resolveFetchTarget } from '../src/fetch-target.js'
import { allowedBy, isPublicAddress, parseCidr, type Cidr } from '../src/webhook.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100

const octet = fc.nat({ max: 255 })
const v4 = fc.tuple(octet, octet, octet, octet).map((parts) => parts.join('.'))
const allowAll = ['0.0.0.0/0', '::/0'].map((net) => parseCidr(net)!) as Cidr[]

const url = (host: string): URL => new URL(`http://${host.includes(':') ? `[${host}]` : host}/`)

describe('hard-denied ranges ignore the allowlist', () => {
  it('rejects random loopback, unspecified, link-local and v6 forms', async () => {
    const inside = fc.oneof(
      fc.tuple(octet, octet, octet).map(([a, b, c]) => `127.${a}.${b}.${c}`),
      fc.tuple(octet, octet, octet).map(([a, b, c]) => `0.${a}.${b}.${c}`),
      fc.tuple(octet, octet).map(([a, b]) => `169.254.${a}.${b}`),
      fc.tuple(fc.tuple(octet, octet, octet, octet).map((parts) => parts.map((part) => part.toString(16)).join(':')), octet).map(
        ([tail, last]) => `fe80::${tail}:${last.toString(16)}`,
      ),
      fc.constant('::1'),
      fc.constant('::'),
      fc.constant('0.0.0.0'),
    )
    await fc.assert(
      fc.asyncProperty(inside, async (host) => {
        await expect(resolveFetchTarget(url(host), allowAll)).rejects.toMatchObject({ code: 'private' })
      }),
      { numRuns: RUNS },
    )
  })

  it('still accepts private ranges outside the hard list when allowlisted', async () => {
    const cases: [string, string][] = [
      ['10.1.2.3', '10.0.0.0/8'],
      ['172.20.0.1', '172.16.0.0/12'],
      ['192.168.56.1', '192.168.0.0/16'],
      ['fc00::1', 'fc00::/7'],
      ['fd12:3456::1', 'fc00::/7'],
    ]
    for (const [host, net] of cases) {
      await expect(resolveFetchTarget(url(host), [parseCidr(net)!])).resolves.toMatchObject({ url: url(host) })
    }
  })
})

describe('address classification', () => {
  it('mapped IPv6 classifies exactly like its IPv4 address', async () => {
    await fc.assert(
      fc.asyncProperty(v4, (address) => {
        expect(isPublicAddress(`::ffff:${address}`)).toBe(isPublicAddress(address))
      }),
      { numRuns: RUNS },
    )
  })

  it('allowedBy is exactly membership in a generated network', async () => {
    await fc.assert(
      fc.asyncProperty(fc.nat({ max: 0xffffffff }), fc.nat({ max: 32 }), (value, prefix) => {
        const base = [24, 16, 8, 0].map((shift) => (value >>> shift) & 0xff).join('.')
        const net = parseCidr(`${base}/${prefix}`)!
        const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0
        const first = (value & mask) >>> 0
        const text = (address: number): string => [24, 16, 8, 0].map((shift) => (address >>> shift) & 0xff).join('.')
        expect(allowedBy(text(first), [net])).toBe(true)
        if (prefix > 0 && prefix < 32) expect(allowedBy(text((first + 2 ** (32 - prefix)) >>> 0), [net])).toBe(false)
      }),
      { numRuns: RUNS },
    )
  })

  it('rejects malformed CIDR instead of guessing', () => {
    for (const raw of ['10.0.0.0/33', '::1/129', '10.0.0.256', '10.0.0.0/', '/8', 'x', '', '10.0.0.0/-1', '10.0.0.0/8/8']) {
      expect(parseCidr(raw)).toBeNull()
    }
  })
})
