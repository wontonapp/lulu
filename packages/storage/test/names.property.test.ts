import path from 'node:path'

import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { extOf, mimeOf, previewKind, safeFilename } from '../src/files.js'
import { cleanId, cleanRel, cleanSharedName, StorageError } from '../src/layout.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100

const name = fc.stringMatching(/^[\p{L}\p{N}._@+()\- 中🙂/\\:"'*?<>|]{0,120}$/u)

describe('upload names', () => {
  it('always yield one safe, bounded component', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'grapheme', maxLength: 40 }), (raw) => {
        const safe = safeFilename(raw)
        expect(safe.length).toBeGreaterThan(0)
        expect(safe.length).toBeLessThanOrEqual(180)
        expect(safe).not.toContain('/')
        expect(safe).not.toContain('\0')
        expect(path.basename(safe)).toBe(safe)
        expect(safe).not.toBe('.')
        expect(safe).not.toBe('..')
      }),
      { numRuns: RUNS },
    )
  })

  it('keeps Chinese, emoji and the extension of an ordinary filename', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[\p{L}\p{N}]/u), fc.stringMatching(/^[\p{L}\p{N}🙂]{0,20}$/u), (first, rest) => {
        const safe = safeFilename(`${first}${rest}报告🙂.pdf`)
        expect(safe).toContain('报告🙂')
        expect(safe.endsWith('.pdf')).toBe(true)
      }),
      { numRuns: RUNS },
    )
  })

  it('takes the basename and falls back for graph characters', () => {
    expect(safeFilename('/a/b/c.txt')).toBe('c.txt')
    expect(safeFilename('a/b/')).toBe('b')
    expect(safeFilename('', 'upload')).toBe('upload')
    expect(safeFilename('***', 'file')).toBe('_')
  })

  it('classifies extensions without trusting their case', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[a-zA-Z]{1,6}$/), (ext) => {
        expect(extOf(`x.${ext}`)).toBe(ext.toLowerCase())
      }),
      { numRuns: RUNS },
    )
    expect(extOf('Dockerfile')).toBe('dockerfile')
    expect(extOf('.gitignore')).toBe('gitignore')
    expect(extOf('no-dot')).toBe('')
    expect(mimeOf('a.PNG')).toBe('image/png')
    expect(previewKind('a.PNG')).toBe('image')
    expect(previewKind('a.png')).toBe('image')
    expect(previewKind('a.Pdf')).toBe('pdf')
    expect(previewKind('a.DOCX')).toBe('office')
    expect(previewKind('a.md')).toBe('text')
  })
})

describe('relative paths', () => {
  it('normalises slashes, dots and empty segments', () => {
    fc.assert(
      fc.property(fc.array(fc.stringMatching(/^[a-z0-9]{1,5}$/), { maxLength: 5 }), (parts) => {
        const messy = `/${parts.map((part) => `./${part}/`).join('//')}/`
        const clean = cleanRel(messy)
        expect(clean).toBe(parts.join('/'))
        expect(cleanRel(clean)).toBe(clean)
        if (parts.length > 0) expect(clean.startsWith('/')).toBe(false)
      }),
      { numRuns: RUNS },
    )
  })

  it('rejects NUL, backslash and any dot-dot segment', () => {
    expect(() => cleanRel('a\0b')).toThrow(StorageError)
    expect(() => cleanRel('a\\b')).toThrow(StorageError)
    expect(() => cleanRel('a/../b')).toThrow(StorageError)
    expect(() => cleanRel('../b')).toThrow(StorageError)
  })

  it('ids are a single safe component of at most 64 characters', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/), (id) => {
        expect(cleanId(id, 'id')).toBe(id)
      }),
      { numRuns: RUNS },
    )
    for (const bad of ['', '-a', '.a', 'a/b', 'a b', 'a'.repeat(65), '..']) expect(() => cleanId(bad, 'id')).toThrow(StorageError)
    expect(cleanSharedName('a-b')).toBe('a-b')
    expect(() => cleanSharedName('A-b')).toThrow(StorageError)
  })
})
