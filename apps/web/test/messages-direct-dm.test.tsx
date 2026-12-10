// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MessagesPage } from '../src/features/notifications/messages-page'

vi.mock('../src/lib/query-cache', () => ({ useCacheVerified: () => true }))

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

const friend = { userId: 'u1', name: '小鹿', username: 'lu', image: null, status: 'accepted', starred: false, dmId: null, dmTaskId: null, lastMessage: null, unread: 0, updatedAt: '' }

function stub(input: RequestInfo | URL): Promise<Response> {
  const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
  if (url.endsWith('/api/contacts')) return Promise.resolve(json({ contacts: [friend], requests: [], outgoing: [], blockedBy: [], me: null }))
  if (url.endsWith('/api/contacts/u1/dm')) return Promise.resolve(json({ dmId: 'd1', taskId: 't1' }))
  return Promise.resolve(json({ dms: [], groups: [], tasks: [] }))
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(stub))
  window.matchMedia = ((query: string) => ({
    matches: query.includes('max-width: 767px'),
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

describe('the messages page', () => {
  it('opens the private chat instead of the address book', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/messages']}>
          <Routes>
            <Route path="/messages" element={<MessagesPage />} />
            <Route path="/dm/:taskId" element={<div>私聊页</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.click(await screen.findByRole('button', { name: /小鹿/ }))
    expect(await screen.findByText('私聊页')).toBeTruthy()
  })
})
