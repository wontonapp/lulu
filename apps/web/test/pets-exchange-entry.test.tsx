// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MyPetsPage } from '../src/features/pets/my-pets-page'

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

const trade = (id: string, incoming: boolean, status = 'open') => ({
  id,
  incoming,
  other: '阿布',
  otherUsername: 'abu',
  give: { kind: 'pet', name: '小松鼠', portrait: null },
  want: { kind: 'pet', name: '三花', portrait: null },
  status,
  createdAt: new Date().toISOString(),
})

function stub(input: RequestInfo | URL): Promise<Response> {
  const url = String(input)
  if (url.endsWith('/api/mint/trades')) {
    return Promise.resolve(json({ trades: [trade('t1', true), trade('t2', true), trade('t3', false), trade('t4', true, 'accepted')] }))
  }
  if (url.endsWith('/api/mint/pets')) return Promise.resolve(json({ pets: [] }))
  if (url.endsWith('/api/mint/potions')) return Promise.resolve(json({ potions: [] }))
  if (url.includes('/api/mint/items')) return Promise.resolve(json({ items: [] }))
  if (url.endsWith('/api/mint/resale')) return Promise.resolve(json({ listings: [] }))
  if (url.endsWith('/api/mint/credits')) return Promise.resolve(json({ tradable: 10, bound: 0, total: 10 }))
  if (url.includes('/api/mint/credits/entries')) return Promise.resolve(json({ entries: [], nextCursor: null }))
  return Promise.resolve(json({}))
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(stub))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('the my-pets page', () => {
  it('has one exchange entry that counts the offers waiting on you', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/pets']}>
          <Routes>
            <Route path="/pets" element={<MyPetsPage />} />
            <Route path="/pets/transfers" element={<div>交换页</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const entry = await screen.findByRole('link', { name: /交换/ })
    expect(entry.getAttribute('href')).toBe('/pets/transfers')
    await waitFor(() => expect(entry.textContent).toContain('2'))
  })
})
