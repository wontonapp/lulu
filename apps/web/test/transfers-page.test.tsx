// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TransfersPage } from '../src/features/pets/transfers-page'

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

interface Trade {
  id: string
  incoming: boolean
  other: string
  otherUsername: string
  give: { kind: 'pet'; name: string; portrait: null }
  want: { kind: 'pet'; name: string; portrait: null }
  status: string
  createdAt: string
}

let trades: Trade[] = []
let deleted: string[] = []

const pet = (name: string) => ({ kind: 'pet' as const, name, portrait: null })

function stub(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input)
  if (url.endsWith('/api/mint/trades')) return Promise.resolve(json({ trades }))
  if (url.includes('/api/mint/trades/') && init?.method === 'DELETE') {
    const id = url.split('/').pop()!
    deleted.push(id)
    trades = trades.map((trade) => (trade.id === id ? { ...trade, status: 'cancelled' } : trade))
    return Promise.resolve(json({ ok: true }))
  }
  return Promise.resolve(json({}))
}

beforeEach(() => {
  deleted = []
  trades = [
    { id: 't1', incoming: true, other: '阿布', otherUsername: 'abu', give: pet('小松鼠'), want: pet('三花'), status: 'open', createdAt: new Date().toISOString() },
    { id: 't2', incoming: false, other: '阿布', otherUsername: 'abu', give: pet('小灰'), want: pet('布丁'), status: 'open', createdAt: new Date().toISOString() },
    { id: 't3', incoming: false, other: '阿布', otherUsername: 'abu', give: pet('团子'), want: pet('芝麻'), status: 'accepted', createdAt: new Date().toISOString() },
  ]
  vi.stubGlobal('fetch', vi.fn(stub))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/pets/transfers']}>
        <Routes>
          <Route path="/pets/transfers" element={<TransfersPage />} />
          <Route path="/pets" element={<div>噜噜页</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('exchange page', () => {
  it('separates pending from finished and lets only the sender withdraw', async () => {
    mount()
    await screen.findByText('待处理')
    await screen.findByText('已完成')
    expect(screen.getByRole('button', { name: '确认' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '拒绝' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '撤回' })).toBeTruthy()
    expect(screen.getByText(/成了 ·/)).toBeTruthy()
  })

  it('keeps the withdrawn offer as a finished record', async () => {
    mount()
    fireEvent.click(await screen.findByRole('button', { name: '撤回' }))
    await screen.findByText(/已撤回 ·/)
    expect(deleted).toEqual(['t2'])
    expect(screen.getByText(/成了 ·/)).toBeTruthy()
  })
})
