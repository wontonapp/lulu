import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { normalizePublicFile } from '../src/preview.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100
const segment = fc.stringMatching(/^[\w@+()（）\u4e00-\u9fff-]{1,20}$/)
const relative = fc.array(segment, { minLength: 1, maxLength: 4 }).map((parts) => parts.join('/'))

describe('public paths', () => {
  it('are relative, normalised and idempotent', () => {
    fc.assert(
      fc.property(relative, (path) => {
        const once = normalizePublicFile(path)
        expect(once.startsWith('/')).toBe(false)
        expect(once).not.toContain('//')
        expect(normalizePublicFile(once)).toBe(once)
        expect(normalizePublicFile(`/${path}`)).toBe(once)
        expect(normalizePublicFile(`workspace/${path}`)).toBe(once)
        expect(normalizePublicFile(`public/${path}`)).toBe(once)
      }),
      { numRuns: RUNS },
    )
  })

  it('defaults to index.html for empty input', () => {
    for (const raw of [undefined, '', ' ', '/', 'workspace/', 'public/']) expect(normalizePublicFile(raw)).toBe('index.html')
  })

  it('rejects traversal, backslashes and control characters', () => {
    for (const raw of ['../x', 'a/../b', 'a\\b', 'a\0b', 'a//b']) {
      expect(() => normalizePublicFile(raw), raw).toThrow()
    }
  })

  it('keeps Chinese names and nested directories', () => {
    expect(normalizePublicFile('作品/首页.html')).toBe('作品/首页.html')
    expect(normalizePublicFile('/a/./b')).toBe('a/./b')
  expect(normalizePublicFile('/workspace/public/作品/首页.html')).toBe('作品/首页.html')
  })

  it('a stripped prefix cannot expose another slash or space', () => {
    expect(normalizePublicFile('workspace/ /@')).toBe('@')
    expect(normalizePublicFile('/ /x')).toBe('x')
  })
})
