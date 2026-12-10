// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AppShell } from '../src/features/shell/app-shell'
import { SCREEN_ROOT, useKeyboard } from '../src/features/shell/screen'

const FULL = 800
/** The main pointer of the device under test. */
let pointer: 'coarse' | 'fine' | 'none' = 'coarse'

/** A phone as iOS behaves: the layout keeps its height, only the visual viewport says what can be seen. */
function phone() {
  const runs: Record<string, Set<() => void>> = {}
  const vv = {
    height: FULL,
    offsetTop: 0,
    scale: 1,
    addEventListener: (type: string, run: () => void) => (runs[type] ??= new Set()).add(run),
    removeEventListener: (type: string, run: () => void) => runs[type]?.delete(run),
  }
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: FULL })
  Object.defineProperty(window, 'scrollY', { configurable: true, writable: true, value: 0 })
  Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 5 })
  pointer = 'coarse'
  const scrollTo = vi.fn((_: number, y: number) => {
    ;(window as unknown as { scrollY: number }).scrollY = y
    vv.offsetTop = 0
  })
  window.scrollTo = scrollTo as unknown as typeof window.scrollTo
  const set = (next: Partial<typeof vv>): void => act(() => {
    Object.assign(vv, next)
    for (const type of ['resize', 'scroll']) runs[type]?.forEach((run) => run())
  })
  return { vv, set, scrollTo }
}

/** What the shell is held to: the visible height and where it starts, or null while it follows the layout. */
function pinned(): { height: number; top: number } | null {
  const root = document.documentElement
  if (!root.hasAttribute('data-screen-pinned')) return null
  return { height: parseFloat(root.style.getPropertyValue('--screen-h')), top: parseFloat(root.style.getPropertyValue('--screen-top')) }
}

const frames = (): Promise<void> => act(async () => {
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined))))
})

function mount(page: React.ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <div {...SCREEN_ROOT}>
      <MemoryRouter initialEntries={['/messages']}>
        <Routes>
          <Route element={<AppShell warm={[]} />}>
            <Route path="/messages" element={page} />
          </Route>
        </Routes>
      </MemoryRouter>
    </div>
    </QueryClientProvider>,
  )
}

const tabs = (): HTMLElement | null => screen.queryByRole('navigation')

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }))))
  window.matchMedia = ((query: string) => ({ matches: query.includes('max-width: 767px') || query === `(pointer: ${pointer})`, media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia
})
afterEach(() => {
  cleanup()
  document.documentElement.style.removeProperty('overflow-y')
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1024 })
  vi.unstubAllGlobals()
})

describe('the shell on a phone follows what can be seen', () => {
  it('holds any page to the part the keyboard leaves, and lets go when it closes', async () => {
    const { set } = phone()
    mount(<textarea aria-label="box" />)
    expect(pinned()).toBeNull()
    expect(tabs()).not.toBeNull()

    screen.getByLabelText('box').focus()
    set({ height: 460, offsetTop: 30 })
    expect(pinned()).toEqual({ height: 460, top: 30 })
    expect(tabs()).toBeNull()

    set({ height: FULL, offsetTop: 0 })
    await frames()
    expect(pinned()).toBeNull()
    expect(tabs()).not.toBeNull()
  })

  it('counts a rich text box as typing', () => {
    const { set } = phone()
    mount(<div aria-label="box" tabIndex={0} ref={(node) => { if (node) Object.defineProperty(node, 'isContentEditable', { configurable: true, value: true }) }} />)
    screen.getByLabelText('box').focus()
    // A hardware-keyboard bar: too small to be a keyboard unless something is being typed in.
    set({ height: FULL - 60 })
    expect(tabs()).toBeNull()
  })

  it('slides a page that never scrolls back when Safari leaves it slid after the keyboard', async () => {
    const { set, scrollTo, vv } = phone()
    document.documentElement.style.overflowY = 'hidden'
    mount(<textarea aria-label="box" className="h-dvh" />)
    screen.getByLabelText('box').focus()
    set({ height: 460, offsetTop: 120 })
    ;(window as unknown as { scrollY: number }).scrollY = 120
    set({ height: FULL, offsetTop: 120 })
    // The leftover offset is not followed: that would put the bottom of the shell below the screen.
    expect(pinned()?.top ?? 0).toBe(0)
    await frames()
    expect(scrollTo).toHaveBeenCalledWith(0, 0)
    expect(vv.offsetTop).toBe(0)
    expect(pinned()).toBeNull()
    expect(tabs()).not.toBeNull()
  })

  it('never lets the shell be taller than the screen when the layout height is stale', () => {
    const { set } = phone()
    mount(<p className="h-dvh">页</p>)
    // Back from the background: the layout still claims the old height, less can be seen.
    set({ height: FULL - 90 })
    expect(pinned()).toEqual({ height: FULL - 90, top: 0 })
    expect(tabs()).not.toBeNull()
  })

  it('recovers when the layout height settles lower than it started', async () => {
    const { set } = phone()
    mount(<textarea aria-label="box" />)
    // The first reading was too tall (a home-screen app before its bars are placed).
    ;(window as unknown as { innerHeight: number }).innerHeight = FULL - 150
    set({ height: FULL - 150 })
    expect(pinned()).toBeNull()
    expect(tabs()).not.toBeNull()
  })

  it('checks a page that never scrolls again on the way back from the background', async () => {
    const { vv, scrollTo } = phone()
    document.documentElement.style.overflowY = 'hidden'
    mount(<p className="h-dvh">页</p>)
    // Nothing fires while the page is hidden.
    vv.offsetTop = 40
    ;(window as unknown as { scrollY: number }).scrollY = 40
    act(() => { window.dispatchEvent(new Event('pageshow')) })
    await frames()
    expect(scrollTo).toHaveBeenCalledWith(0, 0)
    expect(pinned()).toBeNull()
  })

  it('leaves pinch zoom alone', () => {
    const { set } = phone()
    mount(<textarea aria-label="box" />)
    screen.getByLabelText('box').focus()
    set({ height: 400, scale: 2 })
    expect(pinned()).toBeNull()
    expect(tabs()).not.toBeNull()
  })

  it('stops following once nothing uses it', () => {
    const { set } = phone()
    const view = mount(<textarea aria-label="box" />)
    screen.getByLabelText('box').focus()
    set({ height: 460 })
    view.unmount()
    expect(pinned()).toBeNull()
  })

  it('starts over from the new layout when the phone is turned', async () => {
    const { set, vv } = phone()
    mount(<textarea aria-label="box" />)
    screen.getByLabelText('box').focus()
    set({ height: 460 })
    expect(tabs()).toBeNull()

    // Landscape with the keyboard gone and the box still focused: the screen is short, nothing is hidden.
    Object.assign(window, { innerWidth: 700, innerHeight: 390 })
    vv.height = 390
    act(() => { window.dispatchEvent(new Event('orientationchange')) })
    await frames()
    expect(tabs()).not.toBeNull()
    expect(pinned()).toBeNull()
  })

  it('takes the keyboard from a layout that shrinks with it, as Android does', async () => {
    const { set } = phone()
    mount(<textarea aria-label="box" className="h-dvh" />)
    screen.getByLabelText('box').focus()
    ;(window as unknown as { innerHeight: number }).innerHeight = 460
    set({ height: 460 })
    expect(tabs()).toBeNull()
    // The layout already fits what can be seen.
    expect(pinned()).toBeNull()

    ;(window as unknown as { innerHeight: number }).innerHeight = FULL
    set({ height: FULL })
    await frames()
    expect(tabs()).not.toBeNull()
  })

  it('does not pull a page that scrolls the document back to its top', async () => {
    const { set, scrollTo } = phone()
    // No fixed-height page inside the shell: the document itself is what scrolls.
    function Page() {
      return <textarea aria-label="box" data-keyboard={useKeyboard()} />
    }
    render(<div {...SCREEN_ROOT}><Page /></div>)
    const box = screen.getByLabelText('box')
    box.focus()
    set({ height: 460 })
    expect(box.dataset.keyboard).toBe('true')
    ;(window as unknown as { scrollY: number }).scrollY = 300
    set({ height: FULL })
    await frames()
    expect(box.dataset.keyboard).toBe('false')
    expect(scrollTo).not.toHaveBeenCalled()
  })
})

describe('where no soft keyboard comes up the shell is left alone', () => {
  it('does nothing in a browser that does not report the visible part', () => {
    phone()
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: undefined })
    mount(<textarea aria-label="box" />)
    screen.getByLabelText('box').focus()
    ;(window as unknown as { innerHeight: number }).innerHeight = 460
    act(() => { window.dispatchEvent(new Event('resize')) })
    expect(pinned()).toBeNull()
    expect(tabs()).not.toBeNull()
  })

  it('reads a shorter window on a mouse-driven touchscreen laptop as a resize', () => {
    const { set } = phone()
    pointer = 'fine'
    mount(<textarea aria-label="box" className="h-dvh" />)
    screen.getByLabelText('box').focus()
    set({ height: 460 })
    expect(pinned()).toBeNull()
    expect(tabs()).not.toBeNull()
  })

  it('still follows a touch device whose pointer is not reported as coarse', () => {
    const { set } = phone()
    pointer = 'none'
    mount(<textarea aria-label="box" />)
    screen.getByLabelText('box').focus()
    set({ height: 460 })
    expect(tabs()).toBeNull()
  })
})
