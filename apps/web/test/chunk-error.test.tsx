// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Retryable } from '../src/lib/retryable'

beforeEach(() => {
  sessionStorage.clear()
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const missing = () => Promise.reject(new TypeError('Failed to fetch dynamically imported module: https://x/assets/old.js'))

describe('missing chunk page', () => {
  it('stops with a person-readable error when a reload just happened', async () => {
    sessionStorage.setItem('atelier.chunk-reload', String(Date.now()))
    vi.stubGlobal('navigator', { onLine: true, serviceWorker: { getRegistration: async () => undefined, addEventListener: vi.fn(), removeEventListener: vi.fn() } })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })))
    render(<Retryable load={missing} fallback={<p>loading</p>} />)
    expect(await screen.findByText('页面是旧版本，没加载出来')).toBeTruthy()
    expect(screen.getByRole('button', { name: /重试/ })).toBeTruthy()
  })
})

describe('failures with nothing to probe', () => {
  it('shows the retry at once for a non-chunk error', async () => {
    render(<Retryable load={() => Promise.reject(new SyntaxError('boom'))} fallback={<p>loading</p>} />)
    expect(await screen.findByRole('button', { name: /重试/ })).toBeTruthy()
  })

  it('shows the network wait at once while offline', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
    try {
      render(<Retryable load={() => Promise.reject(new TypeError('Failed to fetch dynamically imported module: https://x/a.js'))} fallback={<p>loading</p>} />)
      expect(await screen.findByRole('button', { name: /重试/ })).toBeTruthy()
      expect(screen.getByText('正在等网络…')).toBeTruthy()
    } finally {
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
    }
  })
})
