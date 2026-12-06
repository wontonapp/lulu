import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { humanizePreviewLinks, PREVIEW_LINK_TEXT } from '../src/preview-links.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100

const slug = fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,12}$/)
const signed = fc
  .tuple(
    fc.constantFrom('http://192.0.2.10:3020', 'https://zing.example', 'http://127.0.0.1:3027'),
    slug,
    fc.array(fc.stringMatching(/^[a-z]{1,8}\.[a-z]{1,4}$/), { maxLength: 3 }),
    fc.nat({ max: 4_000_000_000 }),
    fc.stringMatching(/^[A-Za-z0-9_-]{1,24}$/),
    fc.boolean(),
  )
  .map(([origin, id, files, exp, sig, extra]) => {
    const path = files.length === 0 ? 'index.html' : files.join('/')
    return `${origin}/p/${id}/${path}?${extra ? 'v=2&' : ''}exp=${exp}&sig=${sig}`
  })

const plain = fc
  .tuple(fc.constantFrom('https://example.com', 'http://example.com:8080'), fc.array(fc.stringMatching(/^[a-z]{1,8}$/), { maxLength: 3 }))
  .map(([origin, parts]) => `${origin}/${parts.join('/')}`)

describe('signed preview links collapse, ordinary links do not', () => {
  it('replaces every signed occurrence, bare, angled or as a markdown label', () => {
    fc.assert(
      fc.property(signed, fc.stringMatching(/^[a-z ,.!?]{0,20}$/), (link, around) => {
        for (const text of [link, `<${link}>`, `${around}${link}${around}`]) {
          expect(humanizePreviewLinks(text)).toContain(PREVIEW_LINK_TEXT)
        }
        expect(humanizePreviewLinks(`![shot](${link})`)).toBe('shot')
      }),
      { numRuns: RUNS },
    )
  })

  it('keeps the markdown label when there is one', () => {
    fc.assert(
      fc.property(signed, fc.stringMatching(/^[a-z ]{1,20}$/), (link, label) => {
        expect(humanizePreviewLinks(`[${label}](${link})`)).toBe(label.trim() || PREVIEW_LINK_TEXT)
      }),
      { numRuns: RUNS },
    )
  })

  it('leaves unsigned links and urls without the /p/ shape alone', () => {
    fc.assert(
      fc.property(plain, (link) => {
        expect(humanizePreviewLinks(link)).toBe(link)
      }),
      { numRuns: RUNS },
    )
    fc.assert(
      fc.property(signed, (link) => {
        const unsigned = link.replace(/[?&]sig=[A-Za-z0-9_-]+/, '').replace(/\?$/, '')
        expect(humanizePreviewLinks(unsigned)).toBe(unsigned)
      }),
      { numRuns: RUNS },
    )
  })

  it('is idempotent and keeps surrounding punctuation', () => {
    fc.assert(
      fc.property(signed, (link) => {
        const once = humanizePreviewLinks(`${link}, 可以看了`)
        expect(once).toBe(`${PREVIEW_LINK_TEXT}, 可以看了`)
        expect(humanizePreviewLinks(once)).toBe(once)
      }),
      { numRuns: RUNS },
    )
  })
})
