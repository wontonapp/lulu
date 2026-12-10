import { describe, expect, it } from 'vitest'

import { compileDbRules, dbAllows, dbLevels, parsePageManifest, validateManifest } from '../src/pages/manifest.js'

const json = (value: unknown) => JSON.stringify(value)
const owner = { id: 'owner-1', level: 'owner' as const }
const other = { id: 'other-1', level: 'interact' as const }

describe('artifact declaration', () => {
  it('reads the capabilities and normalises origins', () => {
    const result = parsePageManifest(
      json({
        id: 'abc',
        type: 'page',
        title: ' 投票 ',
        capabilities: {
          db: { rules: [{ path: 'votes', read: 'view', write: 'self' }, { path: 'votes/{self}', read: 'view', write: 'interact' }] },
          user: {},
          sample: {},
          network: { origins: ['https://api.open-meteo.com', 'https://api.open-meteo.com/'] },
        },
      }),
    )
    expect(result).toEqual({
      ok: true,
      manifest: {
        title: '投票',
        capabilities: {
          db: { rules: [{ path: 'votes', read: 'view', write: 'self' }, { path: 'votes/{self}', read: 'view', write: 'interact' }] },
          user: {},
          sample: {},
          network: { origins: ['https://api.open-meteo.com'] },
        },
      },
    })
  })

  it('accepts an empty declaration and unknown capabilities', () => {
    expect(parsePageManifest('{}')).toEqual({ ok: true, manifest: { capabilities: {} } })
    expect(validateManifest({ capabilities: { room: {}, mcp: { tools: [] } } })).toEqual({ ok: true, manifest: { capabilities: {} } })
  })

  it.each([
    ['http origin', { network: { origins: ['http://api.open-meteo.com'] } }],
    ['wildcard', { network: { origins: ['https://*.open-meteo.com'] } }],
    ['private IPv4', { network: { origins: ['https://192.168.0.10'] } }],
    ['loopback', { network: { origins: ['https://127.0.0.1:8080'] } }],
    ['path', { network: { origins: ['https://api.open-meteo.com/v1'] } }],
    ['empty origins', { network: { origins: [] } }],
    ['bad upload level', { assets: { upload: 'view' } }],
    ['self without prefix', { db: { rules: [{ path: '{self}', read: 'view' }] } }],
    ['self not last', { db: { rules: [{ path: '{self}/votes', read: 'view' }] } }],
    ['read self alone', { db: { rules: [{ path: 'votes/{self}', read: 'self', write: 'interact' }] } }],
    ['write below read', { db: { rules: [{ path: 'votes', read: 'interact', write: 'view' }] } }],
    ['prefix beside self lacking levels', { db: { rules: [{ path: 'votes', read: 'view' }, { path: 'votes/{self}', read: 'view' }] } }],
    ['self prefix with a half self rule', { db: { rules: [{ path: 'votes', read: 'self', write: 'self' }, { path: 'votes/{self}', read: 'view' }] } }],
  ])('rejects %s', (_name, capabilities) => {
    expect(validateManifest({ capabilities }).ok).toBe(false)
  })

  it('rejects broken json and oversize declarations', () => {
    expect(parsePageManifest('{')).toEqual({ ok: false, error: '不是合法 JSON' })
    expect(parsePageManifest(json({ pad: 'x'.repeat(4_097) })).ok).toBe(false)
  })
})

describe('db rules', () => {
  const rules = compileDbRules({ rules: [{ path: 'votes', read: 'view', write: 'self' }, { path: 'votes/{self}', read: 'view', write: 'interact' }] })

  it('lets everyone read and only the writer change their own vote', () => {
    expect(dbAllows(rules, other, ['votes', 'other-1'], 'read')).toBe(true)
    expect(dbAllows(rules, other, ['votes', 'other-1'], 'write')).toBe(true)
    expect(dbAllows(rules, other, ['votes', 'owner-1'], 'write')).toBe(false)
    expect(dbAllows(rules, owner, ['votes', 'other-1'], 'write')).toBe(false)
  })

  it('keeps data/users private unless a rule at the prefix opens it', () => {
    expect(dbAllows(rules, other, ['data', 'users', 'owner-1', 'notes', 'a'], 'read')).toBe(false)
    expect(dbAllows(rules, other, ['data', 'users', 'other-1', 'notes', 'a'], 'write')).toBe(true)
    const open = compileDbRules({ rules: [{ path: 'data/users', read: 'view', write: 'owner' }, { path: 'data/users/{self}', read: 'view', write: 'interact' }] })
    expect(dbAllows(open, other, ['data', 'users', 'owner-1', 'notes', 'a'], 'read')).toBe(true)
    expect(dbAllows(open, other, ['data', 'users', 'owner-1', 'notes', 'a'], 'write')).toBe(false)
    expect(dbAllows(open, other, ['data', 'users', 'other-1', 'notes', 'a'], 'write')).toBe(true)
  })

  it('defaults to readable and interact-writable, and deep rules override', () => {
    const defaults = compileDbRules(undefined)
    expect(dbLevels(defaults, 'x', ['notes', 'a'])).toEqual({ read: 'view', write: 'interact' })
    const deeper = compileDbRules({ rules: [{ path: 'notes/locked', read: 'view', write: 'owner' }] })
    expect(dbAllows(deeper, other, ['notes', 'locked'], 'write')).toBe(false)
    expect(dbAllows(deeper, owner, ['notes', 'locked'], 'write')).toBe(true)
  })

  it('fails closed on a bad rule list', () => {
    const broken = compileDbRules({ rules: [{ path: 'a', read: 'nope' }] })
    expect(dbAllows(broken, other, ['a', '1'], 'read')).toBe(false)
    expect(dbAllows(broken, owner, ['a', '1'], 'read')).toBe(true)
  })
})
