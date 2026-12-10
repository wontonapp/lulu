// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { ContactsPage } from '../src/features/friends/contacts-page'
import { useDeclineRequest } from '../src/features/friends/data'
import { useNotifications } from '../src/features/notifications/data'
import { setCacheOwner } from '../src/lib/query-cache'

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
const request = { userId: 'u2', name: '同事', username: 'mate', image: null, status: 'pending_in' }

beforeEach(() => {
  setCacheOwner('u1')
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
    if (url.includes('/accept') || url.includes('/requests')) return Promise.resolve(json({}))
    if (url.includes('/api/contacts')) return Promise.resolve(json({ contacts: [], requests: [request], outgoing: [], blockedBy: [], me: null }))
    if (url.includes('/api/agent')) return Promise.resolve(json({ agent: { name: '小灰', state: 'idle', unread: 0 }, chats: [], tasks: [] }))
    if (url.includes('/api/notifications')) return Promise.resolve(json({ unread: 0, notifications: [] }))
    if (url.includes('/api/pets')) return Promise.resolve(json({ pets: [] }))
    if (url.endsWith('/api/dms')) return Promise.resolve(json({ dms: [] }))
    return Promise.resolve(json({}))
  }))
  window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('accepting a friend', () => {
  it('toasts away from the section title', async () => {
    const success = vi.spyOn(toast, 'success')
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/contacts']}>
          <TooltipProvider>
            <Routes>
              <Route path="/contacts" element={<ContactsPage />} />
            </Routes>
          </TooltipProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.click(await screen.findByRole('button', { name: '同意' }))
    await waitFor(() => expect(success).toHaveBeenCalled())
    expect(success.mock.calls[0]?.[1]).toMatchObject({ position: 'bottom-center' })
  })
})

describe('answering a friend request', () => {
  const asked = () => vi.mocked(fetch).mock.calls.filter(([input]) => new URL(String(input), 'http://x').pathname === '/api/notifications').length

  function Probe({ action }: { action: 'accept' | 'decline' }) {
    useNotifications()
    const decline = useDeclineRequest()
    return <button onClick={() => (action === 'decline' ? decline.mutate('u2') : undefined)}>{action}</button>
  }

  it('asks for the notifications again after a decline, so the red dot clears', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <Probe action="decline" />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(asked()).toBe(1))
    fireEvent.click(screen.getByRole('button', { name: 'decline' }))
    await waitFor(() => expect(asked()).toBe(2))
  })

  it('asks for the notifications again after accepting from the contacts page', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    function Dot() {
      useNotifications()
      return null
    }
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/contacts']}>
          <TooltipProvider>
            <Dot />
            <Routes>
              <Route path="/contacts" element={<ContactsPage />} />
            </Routes>
          </TooltipProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const button = await screen.findByRole('button', { name: '同意' })
    await waitFor(() => expect(asked()).toBeGreaterThan(0))
    const before = asked()
    fireEvent.click(button)
    await waitFor(() => expect(asked()).toBeGreaterThan(before))
  })
})
