import { describe, expect, it } from 'vitest'

import { ApiError } from '../src/lib/api'
import { shouldRetry } from '../src/lib/query-retry'

describe('query retry policy', () => {
  it('retries a dropped network three times', () => {
    const error = new ApiError('network', 0, 'offline')
    expect(shouldRetry(0, error)).toBe(true)
    expect(shouldRetry(1, error)).toBe(true)
    expect(shouldRetry(2, error)).toBe(true)
    expect(shouldRetry(3, error)).toBe(false)
  })

  it('retries a server update briefly', () => {
    expect(shouldRetry(0, new ApiError('api_down', 502, 'bad gateway'))).toBe(true)
  })

  it('does not retry a bug or a plain Error', () => {
    expect(shouldRetry(0, new TypeError('items.filter is not a function'))).toBe(false)
    expect(shouldRetry(0, new ApiError('not_found', 404, 'gone'))).toBe(false)
  })
})
