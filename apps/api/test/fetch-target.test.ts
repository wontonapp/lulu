import { describe, expect, it, vi } from 'vitest'

import { parseCidr, WebhookError } from '../src/webhook.js'
import { fetchErrorCategory, resolveFetchTarget } from '../src/fetch-target.js'
import { ToolError, webFetch } from '../src/tools.js'

const dns = vi.hoisted(() => ({ answers: [] as { address: string; family: number }[], fail: false }))
vi.mock('node:dns/promises', () => ({
  lookup: async () => {
    if (dns.fail) throw new Error('ENOTFOUND')
    return dns.answers
  },
}))

const allow = (...nets: string[]) => nets.map((net) => parseCidr(net)!)

describe('resolveFetchTarget', () => {
  it('keeps every validated answer so the caller can fall back between families', async () => {
    dns.fail = false
    dns.answers = [
      { address: '2606:4700:4700::1111', family: 6 },
      { address: '93.184.216.34', family: 4 },
    ]
    const target = await resolveFetchTarget(new URL('http://example.com/x'), [])
    expect(target.addresses.map((entry) => entry.address)).toEqual(['2606:4700:4700::1111', '93.184.216.34'])
    expect(target.url.href).toBe('http://example.com/x')
  })

  it('reports a domain that does not resolve as unresolvable, not private', async () => {
    dns.fail = true
    await expect(resolveFetchTarget(new URL('http://nope.invalid/'), [])).rejects.toMatchObject({ code: 'unresolvable' })
  })

  it('refuses private answers that no fetch allowlist names', async () => {
    dns.fail = false
    dns.answers = [{ address: '10.1.2.3', family: 4 }]
    await expect(resolveFetchTarget(new URL('http://internal.test/'), [])).rejects.toMatchObject({ code: 'private' })
  })

  it('still refuses loopback even when a webhook-style allowlist names it', async () => {
    dns.answers = [{ address: '127.0.0.1', family: 4 }]
    await expect(resolveFetchTarget(new URL('http://api.test/'), allow('127.0.0.0/8'))).rejects.toMatchObject({ code: 'private' })
  })

  it('refuses the metadata address', async () => {
    dns.answers = [{ address: '169.254.169.254', family: 4 }]
    await expect(resolveFetchTarget(new URL('http://meta.test/'), allow('169.254.0.0/16'))).rejects.toMatchObject({ code: 'private' })
  })

  it('refuses IPv4-mapped loopback forms', async () => {
    dns.answers = [{ address: '::ffff:127.0.0.1', family: 6 }]
    await expect(resolveFetchTarget(new URL('http://mapped.test/'), allow('127.0.0.0/8'))).rejects.toMatchObject({ code: 'private' })
  })
})

describe('fetch error mapping', () => {
  it('maps private to blocked_address and unresolvable to upstream_unavailable', () => {
    expect(fetchErrorCategory(new WebhookError('private', 'x'))).toBe('blocked_address')
    expect(fetchErrorCategory(new WebhookError('unresolvable', 'x'))).toBe('upstream_unavailable')
    expect(fetchErrorCategory(new WebhookError('bad_url', 'x'))).toBe('invalid_input')
    expect(fetchErrorCategory(new Error('boom'))).toBe('tool_failed')
  })
})

describe('web.fetch behaviour', () => {
  const ctx = {
    config: { fetchAllowedNets: [], fetchTimeoutMs: 5_000, fetchMaxBytes: 65_536 },
    signal: new AbortController().signal,
  } as never

  it('refuses loopback through the tool even with an allowlist', async () => {
    await expect(webFetch(ctx, { url: 'http://127.0.0.1:9/' })).rejects.toMatchObject({ category: 'blocked_address' })
  })

  it('reports a non-resolving domain as upstream_unavailable', async () => {
    dns.fail = true
    await expect(webFetch(ctx, { url: 'http://nope.invalid/' })).rejects.toMatchObject({ category: 'upstream_unavailable' })
  })

  it('reports a malformed url as invalid_input', async () => {
    await expect(webFetch(ctx, { url: 'file:///tmp/x' })).rejects.toMatchObject({ category: 'invalid_input' })
    await expect(webFetch(ctx, { url: 'file:///tmp/x' })).rejects.toBeInstanceOf(ToolError)
  })
})
