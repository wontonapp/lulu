// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { registerSW, updateSW } = vi.hoisted(() => ({ registerSW: vi.fn(), updateSW: vi.fn(async () => undefined) }))
vi.mock('virtual:pwa-register', () => ({ registerSW }))

import { registerServiceWorker } from '../src/pwa'

let cleanup = (): void => undefined

type Options = {
  onNeedRefresh: () => void
  onRegisteredSW: (url: string, registration: { update: () => Promise<void>; waiting: unknown }) => void
}

beforeEach(() => {
  vi.useFakeTimers()
  updateSW.mockClear()
  registerSW.mockReset()
  registerSW.mockReturnValue(updateSW)
  vi.stubEnv('DEV', false)
})

afterEach(async () => {
  const { forgetRecoveryClaim } = await import('../src/lib/chunk-recovery')
  forgetRecoveryClaim()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  cleanup()
  delete (navigator as { serviceWorker?: unknown }).serviceWorker
})

function boot(): Options {
  cleanup = registerServiceWorker()
  vi.advanceTimersByTime(3000)
  expect(registerSW).toHaveBeenCalledTimes(1)
  return registerSW.mock.calls[0]![0] as Options
}

describe('service worker updates', () => {
  it('checks again while the tab stays open and applies the new worker', () => {
    const update = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { controller: {}, addEventListener: vi.fn(), removeEventListener: vi.fn() } })
    const options = boot()
    options.onRegisteredSW('/sw.js', { update, waiting: {} })
    vi.advanceTimersByTime(10 * 60_000)
    expect(update).toHaveBeenCalledTimes(1)

    // An idle page activates the waiting worker instead of leaving it for a cold open.
    options.onNeedRefresh()
    expect(updateSW).toHaveBeenCalledWith(false)
  })

  it('does not check while the tab is hidden', () => {
    const update = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { controller: {}, addEventListener: vi.fn(), removeEventListener: vi.fn() } })
    const options = boot()
    options.onRegisteredSW('/sw.js', { update, waiting: {} })
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    vi.advanceTimersByTime(10 * 60_000)
    expect(update).not.toHaveBeenCalled()
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  })
})

describe('a missing panel chunk', () => {
  const failed = () => new TypeError('Failed to fetch dynamically imported module: https://x.test/assets/panel-a.js')

  it('lets a boundary claim the failure before reloading', async () => {
    const fetchMock = vi.fn(async () => new Response('', { status: 200, headers: { 'content-type': 'text/javascript' } }))
    vi.stubGlobal('fetch', fetchMock)
    boot()
    window.dispatchEvent(Object.assign(new Event('vite:preloadError'), { payload: failed() }))
    const { claimRecovery } = await import('../src/lib/chunk-recovery')
    claimRecovery()
    await vi.advanceTimersByTimeAsync(600)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('checks the file itself when no boundary claimed it', async () => {
    const fetchMock = vi.fn(async () => new Response('', { status: 200, headers: { 'content-type': 'text/javascript' } }))
    vi.stubGlobal('fetch', fetchMock)
    boot()
    window.dispatchEvent(Object.assign(new Event('vite:preloadError'), { payload: failed() }))
    await vi.advanceTimersByTimeAsync(600)
    expect(fetchMock).toHaveBeenCalled()
  })
})
