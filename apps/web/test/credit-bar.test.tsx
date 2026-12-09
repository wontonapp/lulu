// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CreditBar } from '../src/features/pets/my-pets-page'
import { setCacheOwner } from '../src/lib/query-cache'

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

beforeEach(() => {
  setCacheOwner('u1')
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    const url = String(input)
    if (url === '/api/mint/credits') return Promise.resolve(json({ tradable: 387, bound: 0, total: 387 }))
    if (url.startsWith('/api/mint/credits/entries')) {
      const second = url.includes('cursor=9')
      return Promise.resolve(json({
        entries: [second
          ? { seq: 8, txId: 't0', amount: 5, account: 'bound', boundAmount: 5, tradableAmount: 0, reason: 'refund', business: '预扣退回', status: 'refunded', ref: 'order-0', createdAt: new Date().toISOString() }
          : { seq: 9, txId: 't1', amount: -5, account: 'mixed', boundAmount: -2, tradableAmount: -3, reason: 'mint_hold', business: '药水盲盒', status: 'processing', ref: 'potions', createdAt: new Date().toISOString() }],
        nextCursor: second ? null : 9,
      }))
    }
    return Promise.resolve(json({}))
  }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('credit statement', () => {
  it('shows the business, status and both point sources on one row', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><CreditBar /></QueryClientProvider>)
    fireEvent.click(await screen.findByRole('button', { name: /点数/ }))
    expect(await screen.findByText('药水盲盒')).toBeTruthy()
    expect(screen.getByText('不可交易 2 + 可交易 3')).toBeTruthy()
    expect(screen.getByText('处理中')).toBeTruthy()
    expect(screen.getByText('-5')).toBeTruthy()
  })

  it('loads older rows on demand', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><CreditBar /></QueryClientProvider>)
    fireEvent.click(await screen.findByRole('button', { name: /点数/ }))
    fireEvent.click(await screen.findByRole('button', { name: '加载更多' }))
    expect(await screen.findByText('预扣退回')).toBeTruthy()
    expect(screen.getByText('已退回')).toBeTruthy()
    expect(screen.getAllByText('不可交易').length).toBeGreaterThan(1)
  })
})
