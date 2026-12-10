// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { isMissingChunk, isStaleChunk, recentlyReloaded, recoverMissingChunk } from '../src/lib/chunk-recovery'

const failed = new TypeError('Failed to fetch dynamically imported module: https://x.test/assets/page-abc123.js')

beforeEach(() => {
  sessionStorage.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function stubServiceWorker() {
  const waiting = { postMessage: vi.fn() }
  const registration = { waiting, update: vi.fn(async () => undefined) }
  vi.stubGlobal('navigator', { serviceWorker: { getRegistration: async () => registration, addEventListener: vi.fn(), removeEventListener: vi.fn() } })
  const reload = vi.fn()
  vi.stubGlobal('location', { reload })
  return { waiting, reload }
}

describe('missing chunk recovery', () => {
  it('recognises only the dynamic-import errors', () => {
    expect(isMissingChunk(failed)).toBe(true)
    expect(isMissingChunk(new TypeError('Importing a module script failed.'))).toBe(true)
    expect(isMissingChunk(new TypeError('Failed to fetch'))).toBe(false)
  })

  it('tells a removed file from a lost request', async () => {
    const head = vi.fn()
      .mockResolvedValueOnce(new Response('', { status: 404 }))
      .mockResolvedValueOnce(new Response('', { status: 200, headers: { 'content-type': 'text/javascript' } }))
      .mockResolvedValueOnce(new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } }))
    vi.stubGlobal('fetch', head)
    await expect(isStaleChunk(failed)).resolves.toBe(true)
    await expect(isStaleChunk(failed)).resolves.toBe(false)
    await expect(isStaleChunk(failed)).resolves.toBe(true)
    expect(head).toHaveBeenCalledWith('https://x.test/assets/page-abc123.js', { method: 'HEAD', cache: 'reload' })
  })

  it('skips the waiting worker, reloads once and remembers it', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })))
    const { waiting, reload } = stubServiceWorker()
    await expect(recoverMissingChunk(failed)).resolves.toBe(true)
    expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' })
    expect(reload).toHaveBeenCalledTimes(1)
    expect(recentlyReloaded()).toBe(true)
  })

  it('does not reload a file the server still serves', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 200, headers: { 'content-type': 'text/javascript' } })))
    const { reload } = stubServiceWorker()
    await expect(recoverMissingChunk(failed)).resolves.toBe(false)
    expect(reload).not.toHaveBeenCalled()
  })

  it('stays on the page when a reload just happened', async () => {
    sessionStorage.setItem('atelier.chunk-reload', String(Date.now()))
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })
    await expect(recoverMissingChunk(failed)).resolves.toBe(false)
    expect(reload).not.toHaveBeenCalled()
  })
})
