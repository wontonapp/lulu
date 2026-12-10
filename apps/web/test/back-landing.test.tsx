// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BrowserRouter, Link, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { PetsLayout } from '../src/features/pets/pets-layout'
import { SharePage as TaskSharePage } from '../src/features/share/share-page'
import { ThemeProvider } from '../src/lib/theme'

import { findBack, linkTo } from './find'

let guest = false
vi.mock('../src/features/auth/session', () => ({ useMe: () => ({ data: guest ? null : { id: 'u1', username: 'u1', role: 'member' } }) }))
let sharedPage: unknown = { isPending: true }
vi.mock('../src/features/pages/data', () => ({ useSharedPage: () => sharedPage }))
vi.mock('../src/features/pages/page-shell', () => ({ PageShell: () => null }))
const { SharePage: PageSharePage } = await import('../src/features/pages/share-page')

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

beforeEach(() => {
  guest = false
  sharedPage = { isPending: true }
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
    // The shared conversation never answers: the page's top bar is what is under test.
    if (url.includes('/api/shared/')) return new Promise(() => undefined)
    return Promise.resolve(json({}))
  }))
  window.matchMedia = ((query: string) => ({ matches: query.includes('max-width: 767px'), media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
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

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>
}
const where = (): string => screen.getByTestId('where').textContent ?? ''

function open(path: string, routes: React.ReactNode) {
  window.history.replaceState(null, '', path)
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ThemeProvider>
        <TooltipProvider>
          <BrowserRouter>
            <Routes>{routes}</Routes>
            <Where />
          </BrowserRouter>
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

describe('a shared page opened from a conversation', () => {
  const routes = (
    <>
      <Route path="/side/:id" element={<><Link to="/v/abc">页链接</Link><Link to="/share/abc">对话链接</Link></>} />
      <Route path="/v/:token" element={<PageSharePage />} />
      <Route path="/share/:token" element={<TaskSharePage />} />
      <Route path="/" element={<span>主对话</span>} />
      <Route path="/messages" element={<span>消息</span>} />
    </>
  )

  it.each([['页链接', '/v/abc'], ['对话链接', '/share/abc']])('goes back to that conversation (%s)', async (link, path) => {
    open('/side/s1', routes)
    fireEvent.click(screen.getByRole('link', { name: link }))
    await waitFor(() => expect(where()).toBe(path))
    fireEvent.click(await findBack())
    await waitFor(() => expect(where()).toBe('/side/s1'))
  })

  it('steps up to the messages, not the main conversation, when nothing is behind it', async () => {
    guest = true
    open('/v/abc', routes)
    fireEvent.click(await findBack())
    await waitFor(() => expect(where()).toBe('/messages'))
  })

  it('keeps the way back on a web page whose sharing was stopped', async () => {
    sharedPage = { isPending: false, isError: false, data: { closed: true } }
    open('/v/abc', routes)
    fireEvent.click(await findBack())
    await waitFor(() => expect(where()).toBe('/messages'))
  })
})

describe('the sections of 噜噜专区', () => {
  const routes = (
    <>
      <Route path="/" element={<Link to="/pets">去噜噜专区</Link>} />
      <Route path="/pets" element={<PetsLayout />}>
        <Route index element={<span>我的</span>} />
        <Route path="shop" element={<span>商店</span>} />
        <Route path="mint" element={<span>设计</span>} />
      </Route>
    </>
  )

  it('leaves in one back step after the sections were switched', async () => {
    open('/', routes)
    fireEvent.click(screen.getByRole('link', { name: '去噜噜专区' }))
    await waitFor(() => expect(where()).toBe('/pets'))
    fireEvent.click(await waitFor(() => linkTo('/pets/shop') ?? Promise.reject(new Error('no tab'))))
    await waitFor(() => expect(where()).toBe('/pets/shop'))
    fireEvent.click(linkTo('/pets/mint')!)
    await waitFor(() => expect(where()).toBe('/pets/mint'))
    fireEvent.click(await findBack())
    await waitFor(() => expect(where()).toBe('/'))
  })
})
