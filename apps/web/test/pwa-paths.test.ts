import { describe, expect, it } from 'vitest'

import { NAVIGATE_FALLBACK_DENYLIST } from '../src/pwa-paths'

const bypassed = (path: string): boolean => NAVIGATE_FALLBACK_DENYLIST.some((pattern) => pattern.test(path))

describe('service worker navigation fallback', () => {
  it('leaves the preview links to the edge', () => {
    expect(bypassed('/p/abc')).toBe(true)
    expect(bypassed('/s/token')).toBe(true)
    expect(bypassed('/star-pull/index.html')).toBe(true)
    expect(bypassed('/pets/x')).toBe(false)
  })

  it('leaves the API and health checks alone', () => {
    expect(bypassed('/api/tasks')).toBe(true)
    expect(bypassed('/healthz')).toBe(true)
  })

  it('still answers app routes with the shell', () => {
    expect(bypassed('/')).toBe(false)
    expect(bypassed('/pets')).toBe(false)
    expect(bypassed('/side/abc')).toBe(false)
  })
})
