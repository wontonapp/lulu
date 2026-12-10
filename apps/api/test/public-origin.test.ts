import { describe, expect, it } from 'vitest'

import { publicLink, publicOrigin, PublicOriginError } from '../src/public-origin.js'

describe('public origin', () => {
  it('separates unconfigured from an unusable address', () => {
    expect(() => publicOrigin('')).toThrow(PublicOriginError)
    try {
      publicOrigin('')
    } catch (error) {
      expect((error as PublicOriginError).reason).toBe('unconfigured')
    }
    for (const bad of ['https://app.example.com/path', 'https://app.example.com/?q=1', 'https://user:pass@app.example.com']) {
      expect(() => publicOrigin(bad)).toThrow(PublicOriginError)
      try {
        publicOrigin(bad)
      } catch (error) {
        expect((error as PublicOriginError).reason).toBe('invalid')
        expect((error as PublicOriginError).source).toBe('origin')
      }
    }
    try {
      publicOrigin('http://10.1.2.3:3020')
    } catch (error) {
      expect((error as PublicOriginError).reason).toBe('invalid')
      expect((error as PublicOriginError).source).toBe('origin')
    }
  })

  it('omits links when notifications have no usable base', () => {
    expect(publicLink('', '/t/one')).toBeNull()
    expect(publicLink('http://127.0.0.1:3020', '/t/one')).toBeNull()
    expect(publicLink('https://app.example.com', '/t/one')).toBe('https://app.example.com/t/one')
  })
})
