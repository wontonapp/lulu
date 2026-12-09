// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useNavigate, type NavigateFunction } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { App } from '../src/App'
import { setCacheOwner } from '../src/lib/query-cache'

import { findLinkTo, linkTo } from './find'

/** The files page's code, held back until the test lets it through. */
const code = vi.hoisted(() => {
  let arrive!: () => void
  const arrived = new Promise<void>((resolve) => (arrive = resolve))
  return { arrived, arrive }
})
vi.mock('../src/features/files/files-page', async () => {
  await code.arrived
  return { FilesPage: () => <h1>文件页</h1> }
})
/** Two more pages that stay on their way for as long as a test needs. */
const slow = vi.hoisted(() => {
  const gate = () => {
    let arrive!: () => void
    const arrived = new Promise<void>((resolve) => (arrive = resolve))
    return { arrived, arrive }
  }
  return { pages: gate(), help: gate() }
})
vi.mock('../src/features/pages/pages-page', async () => {
  await slow.pages.arrived
  return { PagesPage: () => <h1>网页页</h1> }
})
vi.mock('../src/features/help/help-page', async () => {
  await slow.help.arrived
  return { HelpPage: () => <h1>帮助页</h1> }
})
vi.mock('../src/features/lulu/lulu-page', () => ({ LuluPage: () => <h1>噜噜页</h1> }))
vi.mock('../src/features/projects/projects-page', () => {
  throw new Error('Failed to fetch')
})

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

beforeEach(() => {
  setCacheOwner('u1')
  localStorage.clear()
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
    if (url.includes('/api/auth/me')) return Promise.resolve(json({ user: { id: 'u1', username: 'ada', role: 'member' } }))
    if (url.endsWith('/api/agent')) return Promise.resolve(json({ agent: { name: '小白', pet: { id: 'p1', name: '小白', portrait: null, portraitSmall: null } }, tasks: [] }))
    if (url.endsWith('/api/apps')) return Promise.resolve(new Response('Not Found', { status: 404 }))
    if (url.includes('/api/events')) return new Promise<Response>(() => undefined)
    return Promise.resolve(json({}))
  }))
  window.matchMedia = ((query: string) => ({ matches: query.includes('max-width: 767px'), media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

let go: NavigateFunction
function Steer() {
  go = useNavigate()
  return null
}

function openMe() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/me']} useTransitions={false}>
        <App />
        <Steer />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('opening a page for the first time in this visit', () => {
  it('keeps the page and the tab bar on screen until the new page can paint', async () => {
    openMe()
    const card = await findLinkTo('/files', 10_000)
    const bar = screen.getByRole('navigation')
    const removed = vi.fn()
    new MutationObserver((changes) => changes.some((change) => change.removedNodes.length > 0) && removed()).observe(bar.parentElement!, { childList: true })

    fireEvent.click(card)
    await act(() => new Promise((done) => setTimeout(done, 50)))
    expect(screen.getByRole('navigation')).toBe(bar)
    expect(linkTo('/files')).toBe(card)
    expect(removed).not.toHaveBeenCalled()

    // A wait long enough to notice gets the eyes over the page; the bar stays.
    await screen.findByRole('status')
    expect(screen.getByRole('navigation')).toBe(bar)
    expect(removed).not.toHaveBeenCalled()

    await act(async () => code.arrive())
    await screen.findByRole('heading', { name: '文件页' })
    await waitFor(() => expect(linkTo('/files')).toBeNull())
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('opens the page tapped last when an earlier tap is still waiting', async () => {
    openMe()
    fireEvent.click(await findLinkTo('/pages', 10_000))
    fireEvent.click(linkTo('/lulu')!)
    await screen.findByRole('heading', { name: '噜噜页' })

    await act(async () => slow.pages.arrive())
    await act(() => new Promise((done) => setTimeout(done, 50)))
    expect(screen.getByRole('heading', { name: '噜噜页' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: '网页页' })).toBeNull()
  })

  it('lifts the cover at once when the browser goes back after it came down', async () => {
    openMe()
    const card = await findLinkTo('/help', 10_000)
    fireEvent.click(card)
    await screen.findByRole('status')
    await act(async () => void go(-1))
    expect(screen.queryByRole('status')).toBeNull()
    expect(linkTo('/help')).toBe(card)
  })

  it('drops the wait when the browser goes back before the page arrives', async () => {
    openMe()
    const card = await findLinkTo('/help', 10_000)
    fireEvent.click(card)
    await act(async () => void go(-1))
    await act(() => new Promise((done) => setTimeout(done, 400)))
    expect(screen.queryByRole('status')).toBeNull()
    expect(linkTo('/help')).toBe(card)

    await act(async () => slow.help.arrive())
    await act(() => new Promise((done) => setTimeout(done, 50)))
    expect(screen.queryByRole('heading', { name: '帮助页' })).toBeNull()
    expect(linkTo('/help')).toBe(card)
  })

  it('says so on the new page when its code cannot be fetched', async () => {
    openMe()
    fireEvent.click(await findLinkTo('/projects', 10_000))
    expect(await screen.findByRole('button', { name: '重试' })).toBeTruthy()
    expect(linkTo('/projects')).toBeNull()
  })
})
