import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { vi } from 'vitest'

import { App } from '../src/App'
import { setCacheOwner } from '../src/lib/query-cache'

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

/** A signed-in phone-sized browser whose network answers every page with an empty list. */
export function stubSignedInPhone(): void {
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
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('max-width: 767px'), media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false }))
}

/** The pair of stubSignedInPhone: call it from afterEach. */
export function resetAppEnv(): void {
  cleanup()
  vi.unstubAllGlobals()
  setCacheOwner(null)
  localStorage.clear()
}

export function renderAppAt(path: string): void {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]} useTransitions={false}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}
