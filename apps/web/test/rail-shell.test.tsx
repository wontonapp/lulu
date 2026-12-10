// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Link, MemoryRouter, Route, Routes, useNavigate, type NavigateFunction } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { RailShell } from '../src/features/agents/rail-shell'

import { linkTo } from './find'

vi.mock('../src/features/agents/agent-rail', () => ({ AgentRail: () => <Link to="/list">rail</Link> }))

let go: NavigateFunction
/** What the page's size observers would hear when its content gets taller. */
let grown: (() => void)[] = []
function Steer() {
  go = useNavigate()
  return null
}

beforeEach(() => {
  window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  grown = []
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly changed: () => void) {}
    observe() { grown.push(this.changed) }
    unobserve() {}
    disconnect() { grown = grown.filter((one) => one !== this.changed) }
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function open() {
  render(
    <MemoryRouter initialEntries={['/home']}>
      <Routes>
        <Route path="/home" element={<RailShell><p>home</p></RailShell>} />
        <Route path="/list" element={<RailShell><Link to="/item">item</Link></RailShell>} />
        <Route path="/item" element={<RailShell><p>one item</p></RailShell>} />
      </Routes>
      <Steer />
    </MemoryRouter>,
  )
}

/** The element that scrolls the page beside the rail. */
const column = (): HTMLElement => document.querySelector<HTMLElement>('[data-page-area] > *')!

describe('a page beside the rail on a computer', () => {
  it('takes the keyboard when it is opened from the rail, so the paging keys scroll it', async () => {
    open()
    const entry = await waitFor(() => {
      const link = linkTo('/list')
      if (!link) throw new Error('rail not loaded')
      return link
    })
    entry.focus()
    fireEvent.click(entry)
    await screen.findByRole('link', { name: 'item' })
    expect(column().contains(document.activeElement)).toBe(true)
  })

  it('comes back to where the list was left', async () => {
    open()
    await act(async () => void go('/list'))
    column().scrollTop = 420
    fireEvent.scroll(column())
    fireEvent.click(screen.getByRole('link', { name: 'item' }))
    await screen.findByText('one item')
    expect(column().scrollTop).toBe(0)
    await act(async () => void go(-1))
    await screen.findByRole('link', { name: 'item' })
    expect(column().scrollTop).toBe(420)
  })

  describe('when the list is shorter than the spot it was left at', () => {
    /** jsdom lays nothing out; give the column a height its scroll cannot pass. */
    let tall = 0
    beforeEach(() => {
      const at = new WeakMap<Element, number>()
      Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
        configurable: true,
        get(this: HTMLElement) { return at.get(this) ?? 0 },
        set(this: HTMLElement, value: number) { at.set(this, Math.min(value, tall)) },
      })
    })
    afterEach(() => {
      delete (HTMLElement.prototype as { scrollTop?: number }).scrollTop
    })

    async function leaveAndReturn() {
      open()
      tall = 1000
      await act(async () => void go('/list'))
      column().scrollTop = 420
      fireEvent.scroll(column())
      fireEvent.click(screen.getByRole('link', { name: 'item' }))
      await screen.findByText('one item')
      tall = 100
      await act(async () => void go(-1))
      await screen.findByRole('link', { name: 'item' })
    }

    it('follows the list down to the spot as it loads', async () => {
      await leaveAndReturn()
      expect(column().scrollTop).toBe(100)
      tall = 1000
      act(() => grown.forEach((changed) => changed()))
      expect(column().scrollTop).toBe(420)
    })

    it('lets go as soon as the reader takes the scrollbar', async () => {
      await leaveAndReturn()
      fireEvent.pointerDown(column())
      column().scrollTop = 60
      fireEvent.scroll(column())
      tall = 1000
      act(() => grown.forEach((changed) => changed()))
      expect(column().scrollTop).toBe(60)
    })
  })
})
