import { APICallError } from 'ai'
import { readUpstreamTag, roundCategory, withUpstreamTag } from '@cellar/shared'
import { describe, expect, it } from 'vitest'

import { failureText } from '../src/models/upstream.js'

function refusal(extra: Partial<ConstructorParameters<typeof APICallError>[0]> = {}): APICallError {
  return new APICallError({
    message: "Invalid 'tools[0].function.name': string does not match pattern",
    url: 'https://upstream.example.com/v1/chat/completions',
    requestBodyValues: {},
    statusCode: 400,
    responseBody: JSON.stringify({ error: { message: 'bad name', type: 'invalid_request_error' } }),
    ...extra,
  })
}

describe('the stored failure text of a model call', () => {
  it('lets the status and error code be read back from a rejected request', () => {
    const text = failureText(refusal())
    expect(readUpstreamTag(text)).toEqual({ status: 400, code: 'invalid_request_error' })
    expect(text).toContain('tools[0]')
  })

  it('falls back to the error.code and reads a status alone when the body has no code', () => {
    expect(readUpstreamTag(failureText(refusal({ responseBody: JSON.stringify({ error: { code: 'bad_name' } }) }))).code).toBe('bad_name')
    expect(readUpstreamTag(failureText(refusal({ responseBody: 'not json' })))).toEqual({ status: 400, code: null })
  })

  it('keeps the status when the upstream error code is a number', () => {
    expect(readUpstreamTag(failureText(refusal({ responseBody: JSON.stringify({ error: { code: '1210' } }) })))).toEqual({ status: 400, code: '1210' })
  })

  it('keeps the tag on a wording too long to store whole', () => {
    const text = failureText(refusal({ message: 'x'.repeat(5_000) }))
    expect(text.length).toBeLessThanOrEqual(2_000)
    expect(readUpstreamTag(text)).toEqual({ status: 400, code: 'invalid_request_error' })
  })

  it('leaves a plain error without a tag, and never tags twice', () => {
    expect(readUpstreamTag(failureText(new Error('boom')))).toEqual({ status: null, code: null })
    const once = failureText(refusal())
    expect(withUpstreamTag(once, 400, 'invalid_request_error')).toBe(once)
  })
})

describe('the round category a failure is filed under', () => {
  it('files a rejected key as a permission problem', () => {
    expect(roundCategory('failed', 'key_invalid')).toBe('permission_denied')
  })
})
