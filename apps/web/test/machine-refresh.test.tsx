// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router'

import { MachinePage } from '../src/features/pets/machine-page'

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }))
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}

function machine(owned: boolean) {
  return {
    machine: {
      id: 'm1',
      title: '森林',
      kind: 'character',
      category: 'theme',
      color: '#7fae7a',
      price: 10,
      ownedFrame: false,
      pity: { rareIn: 10, hiddenIn: null },
      total: 2,
      entries: [
        { id: 'bunny', tier: 'common', name: '兔子', material: true, portrait: null, clip: null, probability: 80, owned },
        { id: 'fox', tier: 'rare', name: '狐狸', material: true, portrait: null, clip: null, probability: 17, owned: false },
        { id: 'star', tier: 'hidden', name: '星空小白', material: false, portrait: null, clip: null, probability: 0, owned: false },
      ],
    },
  }
}

describe('open result refreshes the page', () => {
  it('updates the owned entry without a reload and shows no ticket copy', async () => {
    let owned = false
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/api/mint/machines/m1/open')) {
        owned = true
        return json({
          item: { manifest: { name: '兔子' }, portrait: null },
          tier: 'common', duplicate: false, frame: false, repeat: false, pet: { id: 'p1', name: '兔子' },
          progress: { owned: 1, total: 2 },
          pity: { rareIn: 10, hiddenIn: null },
        })
      }
      if (url.endsWith('/api/mint/machines/m1')) return json(machine(owned))
      if (url.includes('/api/mint/credits')) return json({ tradable: 20, bound: 0, total: 20 })
      if (url.endsWith('/api/mint/opens')) return json({ opens: [] })
      if (url.endsWith('/api/mint/machines')) return json({ machines: [] })
      return json({})
    }))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/pets/machines/m1']}>
          <Routes>
            <Route path="/pets/machines/:id" element={<MachinePage />} />
            <Route path="/pets/:id" element={<div>宠物详情页</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    await screen.findByText((_, node) => node?.tagName === 'P' && (node.textContent ?? '').startsWith('点数'))
    expect(document.body.textContent).not.toContain('券')
    expect(document.body.textContent).toContain('？')

    fireEvent.click(screen.getByText('扭一次 · 10 点数'))
    await screen.findByText('扭到了', {}, { timeout: 3000 })
    await waitFor(() => expect(document.body.textContent).toContain('已有 1/2'))

    expect(document.body.textContent).toContain('兔子')
  })

  it('shows the extra pet with sell, gift and trade entries on a duplicate', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/api/mint/machines/m1/open')) {
        return json({
          item: { manifest: { name: '兔子' }, portrait: null },
          tier: 'common', duplicate: true, frame: false, repeat: false, pet: { id: 'p2', name: '兔子' },
          progress: { owned: 2, total: 2 },
          pity: { rareIn: 10, hiddenIn: null },
        })
      }
      if (url.endsWith('/api/mint/machines/m1')) return json(machine(true))
      if (url.includes('/api/mint/credits')) return json({ tradable: 20, bound: 0, total: 20 })
      if (url.endsWith('/api/mint/opens')) return json({ opens: [] })
      if (url.endsWith('/api/mint/machines')) return json({ machines: [] })
      return json({})
    }))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/pets/machines/m1']}>
          <Routes>
            <Route path="/pets/machines/:id" element={<MachinePage />} />
            <Route path="/pets/:id" element={<div>宠物详情页</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    await screen.findByText((_, node) => node?.tagName === 'P' && (node.textContent ?? '').startsWith('点数'))
    fireEvent.click(screen.getByText('扭一次 · 10 点数'))
    await screen.findByText('又是这一款', {}, { timeout: 3000 })
    for (const label of ['送', '交换', '卖']) expect(screen.getByText(label)).toBeTruthy()
    fireEvent.click(screen.getByText('收下'))
    await screen.findByText('宠物详情页')
  })

  it('opens with a UUID key when crypto.randomUUID is absent', async () => {
    const original = globalThis.crypto
    vi.stubGlobal('crypto', { getRandomValues: <T extends ArrayBufferView | null>(array: T): T => original.getRandomValues(array as never) })
    let key = ''
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/api/mint/machines/m1/open')) {
        key = (JSON.parse(String(init?.body)) as { idempotencyKey: string }).idempotencyKey
        return json({
          item: { manifest: { name: '兔子' }, portrait: null },
          tier: 'common', duplicate: false, frame: false, repeat: false, pet: { id: 'p1', name: '兔子' },
          progress: { owned: 1, total: 2 },
          pity: { rareIn: 10, hiddenIn: null },
        })
      }
      if (url.endsWith('/api/mint/machines/m1')) return json(machine(false))
      if (url.includes('/api/mint/credits')) return json({ tradable: 20, bound: 0, total: 20 })
      if (url.endsWith('/api/mint/opens')) return json({ opens: [] })
      if (url.endsWith('/api/mint/machines')) return json({ machines: [] })
      return json({})
    }))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/pets/machines/m1']}>
          <Routes>
            <Route path="/pets/machines/:id" element={<MachinePage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(document.querySelector('[data-track="gacha.draw"]')).toBeTruthy())
    fireEvent.click(document.querySelector('[data-track="gacha.draw"]')!)
    await waitFor(() => expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/))
  })
})
