import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { classifyModelError } from '../src/models/types.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100
const CATEGORIES = ['key_invalid', 'connect_failed', 'model_not_found', 'rate_limited', 'upstream_error']

describe('model error classification', () => {
  it('fixed HTTP statuses always win over the message', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (message) => {
        expect(classifyModelError(401, message)).toBe('key_invalid')
        expect(classifyModelError(403, message)).toBe('key_invalid')
        expect(classifyModelError(404, message)).toBe('model_not_found')
        expect(classifyModelError(429, message)).toBe('rate_limited')
        expect(classifyModelError(500, message)).toBe('upstream_error')
      }),
      { numRuns: RUNS },
    )
  })

  it('transport words classify as connect failures', () => {
    for (const word of ['timed out', 'Timeout', 'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'fetch failed']) {
      expect(classifyModelError(undefined, `x ${word} y`)).toBe('connect_failed')
    }
    for (const status of [408, 504]) expect(classifyModelError(status, 'anything')).toBe('connect_failed')
  })

  it('is deterministic, total and only returns known categories', () => {
    fc.assert(
      fc.property(fc.option(fc.integer({ min: -10, max: 599 }), { nil: undefined }), fc.string({ maxLength: 300 }), (status, message) => {
        const first = classifyModelError(status, message)
        expect(CATEGORIES).toContain(first)
        expect(classifyModelError(status, message)).toBe(first)
      }),
      { numRuns: RUNS },
    )
  })

  it('a key-shaped message without status is still a key problem', () => {
    for (const message of ['invalid api key', 'Unauthorized', 'Incorrect API key provided', 'invalid key']) {
      expect(classifyModelError(undefined, message)).toBe('key_invalid')
    }
  })
})
