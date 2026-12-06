// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { toast, registerSW, updateSW } = vi.hoisted(() => ({ toast: vi.fn(), registerSW: vi.fn(), updateSW: vi.fn(async () => undefined) }))
vi.mock('sonner', () => ({ toast }))
vi.mock('virtual:pwa-register', () => ({ registerSW }))

import { registerServiceWorker } from '../src/pwa'

type Options = {
  onNeedRefresh: () => void
  onRegisteredSW: (url: string, registration: { update: () => Promise<void> }) => void
}

beforeEach(() => {
  vi.useFakeTimers()
  toast.mockClear()
  updateSW.mockClear()
  registerSW.mockReset()
  registerSW.mockReturnValue(updateSW)
  vi.stubEnv('DEV', false)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

function boot(): Options {
  registerServiceWorker()
  vi.advanceTimersByTime(3000)
  expect(registerSW).toHaveBeenCalledTimes(1)
  return registerSW.mock.calls[0]![0] as Options
}

describe('service worker updates', () => {
  it('checks again while the tab stays open and offers a reload when one waits', () => {
    const update = vi.fn(async () => undefined)
    const options = boot()
    options.onRegisteredSW('/sw.js', { update })
    vi.advanceTimersByTime(30 * 60_000)
    expect(update).toHaveBeenCalledTimes(1)

    options.onNeedRefresh()
    expect(toast).toHaveBeenCalledTimes(1)
    const [title, body] = toast.mock.calls[0]!
    expect(title).toContain('新版本')
    expect(body.action.label).toBe('刷新')
    body.action.onClick()
    expect(updateSW).toHaveBeenCalledWith(true)
  })

  it('does not check while the tab is hidden', () => {
    const update = vi.fn(async () => undefined)
    const options = boot()
    options.onRegisteredSW('/sw.js', { update })
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    vi.advanceTimersByTime(30 * 60_000)
    expect(update).not.toHaveBeenCalled()
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  })
})
