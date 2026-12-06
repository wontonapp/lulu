// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router'

import { ShopPage } from '../src/features/pets/shop-page'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}

describe('own resale listings', () => {
  it('marks your listing and removes it after cancel', async () => {
    let listed = true
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/api/mint/resale/p1/cancel')) {
        listed = false
        return json({ ok: true })
      }
      if (url.endsWith('/api/mint/resale')) {
        return json({ listings: listed ? [{ id: 'p1', kind: 'pet', price: 5, mine: true, seller: '我', asset: { id: 'pet-1', name: '三花', portrait: null } }] : [] })
      }
      if (url.endsWith('/api/mint/machines')) return json({ machines: [] })
      if (url.includes('/api/mint/shop')) return json({ items: [] })
      return json({})
    }))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ShopPage />
        </MemoryRouter>
      </QueryClientProvider>,
    )

    await screen.findByText('三花')
    expect(document.body.textContent).toContain('我的')
    expect(document.body.textContent).toContain('在卖')

    fireEvent.click(screen.getByText('撤单'))
    await waitFor(() => expect(screen.queryByText('三花')).toBeNull())
    expect(document.body.textContent).toContain('还没有人挂单')
  })
})
