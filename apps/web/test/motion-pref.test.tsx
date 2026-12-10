// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SettingsDisplayPage } from '../src/features/settings/settings-page'
import { isReducedMotion } from '../src/lib/motion'
import { setCacheOwner } from '../src/lib/query-cache'
import { ThemeProvider } from '../src/lib/theme'

import { forgetMotionChoice, systemMotion } from './motion-system'

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

const sys = systemMotion()

beforeEach(() => {
  sys.set(false)
  forgetMotionChoice()
  setCacheOwner('u1', true)
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
    if (url.includes('/api/profile')) return Promise.resolve(json({ profile: { name: '' } }))
    if (url.endsWith('/api/auth/me')) return Promise.resolve(json({ user: { id: 'u1', username: 'u1', role: 'member' } }))
    return Promise.resolve(json({}))
  }))
  window.matchMedia = ((query: string) => query.includes('prefers-reduced-motion') ? sys.list : ({
    matches: query.includes('max-width: 767px'),
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <MemoryRouter initialEntries={['/me', '/settings/display']}>
          <Routes>
            <Route path="/me" element={<div>我的页</div>} />
            <Route path="/settings/display" element={<SettingsDisplayPage />} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

const motionSwitch = (): Promise<HTMLElement> => screen.findByRole('switch', { name: '动效' })

describe('motion switch in appearance settings', () => {
  it('stays off after the page is mounted again', async () => {
    const first = mount()
    fireEvent.click(await motionSwitch())
    await waitFor(() => expect(document.documentElement.dataset.motion).toBe('reduced'))
    expect(isReducedMotion()).toBe(true)
    first.unmount()

    mount()
    expect((await motionSwitch()).getAttribute('aria-checked')).toBe('false')
    expect(document.documentElement.dataset.motion).toBe('reduced')
  })

  it('starts off when the system asks for reduced motion and nothing was chosen', async () => {
    sys.set(true)
    mount()
    expect((await motionSwitch()).getAttribute('aria-checked')).toBe('false')
    expect(isReducedMotion()).toBe(true)
  })

  it('starts on when the system does not ask for reduced motion', async () => {
    mount()
    expect((await motionSwitch()).getAttribute('aria-checked')).toBe('true')
    expect(isReducedMotion()).toBe(false)
    expect(document.documentElement.dataset.motion).toBe('full')
  })

  it('lets the user turn motion on against the system setting, and remembers it', async () => {
    sys.set(true)
    const first = mount()
    fireEvent.click(await motionSwitch())
    await waitFor(() => expect(isReducedMotion()).toBe(false))
    first.unmount()

    mount()
    expect((await motionSwitch()).getAttribute('aria-checked')).toBe('true')
  })

  it('follows the system while nothing was chosen', async () => {
    mount()
    expect((await motionSwitch()).getAttribute('aria-checked')).toBe('true')
    act(() => sys.set(true))
    await waitFor(() => expect(screen.getByRole('switch', { name: '动效' }).getAttribute('aria-checked')).toBe('false'))
    expect(document.documentElement.dataset.motion).toBe('reduced')
    act(() => sys.set(false))
    await waitFor(() => expect(document.documentElement.dataset.motion).toBe('full'))
  })

  it('keeps the user\'s choice when the system setting changes afterwards', async () => {
    mount()
    fireEvent.click(await motionSwitch())
    await waitFor(() => expect(isReducedMotion()).toBe(true))
    act(() => sys.set(true))
    act(() => sys.set(false))
    expect(isReducedMotion()).toBe(true)
    expect(document.documentElement.dataset.motion).toBe('reduced')
  })

  it('follows a change made in another tab', async () => {
    mount()
    expect((await motionSwitch()).getAttribute('aria-checked')).toBe('true')
    localStorage.setItem('atelier.motion', 'off')
    act(() => void window.dispatchEvent(new StorageEvent('storage', { key: 'atelier.motion' })))
    await waitFor(() => expect(screen.getByRole('switch', { name: '动效' }).getAttribute('aria-checked')).toBe('false'))
    expect(document.documentElement.dataset.motion).toBe('reduced')
  })

  it('goes back to the system setting when another tab clears storage', async () => {
    mount()
    fireEvent.click(await motionSwitch())
    await waitFor(() => expect(isReducedMotion()).toBe(true))
    act(() => forgetMotionChoice())
    await waitFor(() => expect(screen.getByRole('switch', { name: '动效' }).getAttribute('aria-checked')).toBe('true'))
    expect(document.documentElement.dataset.motion).toBe('full')
  })
})
