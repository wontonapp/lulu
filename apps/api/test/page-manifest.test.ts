import { describe, expect, it } from 'vitest'

import { parsePageManifest, validateManifest } from '../src/pages/manifest.js'

const json = (value: unknown) => JSON.stringify(value)

describe('page manifest', () => {
  it('parses all capabilities and normalises origins', () => {
    const result = parsePageManifest(
      json({
        title: ' 天气 ',
        capabilities: {
          storage: { sharedWrite: 'members' },
          model: {},
          network: { origins: ['https://api.open-meteo.com', 'https://api.open-meteo.com/'] },
        },
      }),
    )
    expect(result).toEqual({
      ok: true,
      manifest: {
        title: '天气',
        capabilities: {
          storage: { sharedWrite: 'members' },
          model: {},
          network: { origins: ['https://api.open-meteo.com'] },
        },
      },
    })
  })

  it('defaults the title and owner-only shared writes', () => {
    const result = parsePageManifest(json({ capabilities: { storage: {} } }))
    expect(result).toEqual({ ok: true, manifest: { title: '网页', capabilities: { storage: { sharedWrite: 'owner' } } } })
  })

  it('accepts an empty manifest', () => {
    expect(parsePageManifest('{}')).toEqual({ ok: true, manifest: { title: '网页', capabilities: {} } })
  })

  it.each([
    ['http origin', { network: { origins: ['http://api.open-meteo.com'] } }, '只收 https'],
    ['wildcard', { network: { origins: ['https://*.open-meteo.com'] } }, '不能有通配符'],
    ['private IPv4', { network: { origins: ['https://192.168.0.10'] } }, '是本地地址'],
    ['loopback', { network: { origins: ['https://127.0.0.1:8080'] } }, '是本地地址'],
    ['IPv6 loopback', { network: { origins: ['https://[::1]'] } }, '是本地地址'],
    ['dot local', { network: { origins: ['https://nas.local'] } }, '是本地地址'],
    ['lan name', { network: { origins: ['https://nas'] } }, '是本地地址'],
    ['localhost', { network: { origins: ['https://localhost'] } }, '是本地地址'],
    ['path', { network: { origins: ['https://api.open-meteo.com/v1'] } }, '只写来源'],
    ['empty origins', { network: { origins: [] } }, '不能是空数组'],
    ['too many origins', { network: { origins: Array.from({ length: 11 }, (_, i) => `https://a${i}.example.com`) } }, '最多 10 个'],
    ['unknown capability', { webcam: {} }, '不认识的能力'],
    ['bad sharedWrite', { storage: { sharedWrite: 'all' } }, 'members 或 owner'],
  ])('rejects %s', (_name, capabilities, message) => {
    const result = validateManifest({ capabilities })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain(message)
  })

  it('rejects duplicate capability origins beyond the cap only after dedupe', () => {
    const same = Array.from({ length: 20 }, () => 'https://one.example.com')
    expect(validateManifest({ capabilities: { network: { origins: same } } }).ok).toBe(false)
    const ten = Array.from({ length: 10 }, (_, i) => `https://a${i}.example.com`)
    expect(validateManifest({ capabilities: { network: { origins: ten } } }).ok).toBe(true)
  })

  it('rejects broken json, oversize manifests and stray fields', () => {
    expect(parsePageManifest('{')).toEqual({ ok: false, error: '不是合法 JSON' })
    expect(parsePageManifest(json({ title: 'x'.repeat(4_097) })).ok).toBe(false)
    expect(validateManifest({ extra: true }).ok).toBe(false)
    expect(validateManifest({ capabilities: { model: { temperature: 1 } } }).ok).toBe(false)
  })
})
