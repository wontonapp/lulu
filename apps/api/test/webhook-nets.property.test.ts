import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { localNetsAllowed, parseCidr, type Cidr } from '../src/webhook.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100
const V4 = ['127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16']
const V6 = ['::1/128', 'fc00::/7']
const cidr = (raw: string): Cidr => parseCidr(raw)!

describe('local range reporting', () => {
  it('all-v4 and all-v6 allowlists report only their own family, in a stable order', () => {
    expect(localNetsAllowed([cidr('0.0.0.0/0')])).toEqual([
      '127.0.0.0/8 (loopback)',
      '10.0.0.0/8 (private)',
      '172.16.0.0/12 (private)',
      '192.168.0.0/16 (private)',
    ])
    expect(localNetsAllowed([cidr('::/0')])).toEqual(['::1/128 (loopback)', 'fc00::/7 (private)'])
    expect(localNetsAllowed([])).toEqual([])
  })

  it('reports exactly the ranges a random allowlist touches', () => {
    const octet = fc.nat({ max: 255 })
    const v4 = fc.tuple(octet, octet, octet, octet).map((parts) => parts.join('.'))
    fc.assert(
      fc.property(fc.array(fc.tuple(v4, fc.nat({ max: 32 })), { maxLength: 4 }), (entries) => {
        const nets = entries.map(([address, prefix]) => cidr(`${address}/${prefix}`))
        const reported = localNetsAllowed(nets)
        const expected = V4.filter((range) => {
          const local = cidr(range)
          return nets.some((net) => {
            const shift = BigInt(32 - Math.min(net.prefix, local.prefix))
            return net.value >> shift === local.value >> shift
          })
        })
        expect(reported).toEqual(expected.map((range) => `${range} (${range.startsWith('127.') || range === '::1/128' ? 'loopback' : 'private'})`))
      }),
      { numRuns: RUNS },
    )
  })

  it('a public-only allowlist reports nothing', () => {
    for (const net of ['1.1.1.1', '8.8.8.8/32', '2001:db8::1/32']) expect(localNetsAllowed([cidr(net)])).toEqual([])
  })

  it('does not double-report the same range', () => {
    expect(localNetsAllowed([cidr('127.0.0.0/8'), cidr('127.1.2.3/32'), cidr('0.0.0.0/0')])).toEqual([
      '127.0.0.0/8 (loopback)',
      '10.0.0.0/8 (private)',
      '172.16.0.0/12 (private)',
      '192.168.0.0/16 (private)',
    ])
  })

  it('wide v6 only does not touch v4 slots', () => {
    expect(localNetsAllowed([cidr('::/0'), cidr('1.1.1.1')])).toEqual(V6.map((range) => `${range} (${range === '::1/128' ? 'loopback' : 'private'})`))
  })
})
