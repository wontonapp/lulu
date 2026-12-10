// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setCacheOwner } from '../src/lib/query-cache'
import { StarterPage } from '../src/features/pets/starter-page'

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const pet = (id: string, name: string) => ({
  id,
  ownerId: 'u1',
  characterId: 'cat',
  name,
  via: 'mint',
  status: 'active',
  createdAt: '2026-12-08T00:00:00.000Z',
  character: { id: 'cat', name },
  portrait: null,
  clips: [],
  unlocked: [],
})

const calls: { method: string; url: string; body: unknown }[] = []
let active = 'p1'
let single = false

function stub(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input)
  const method = init?.method ?? 'GET'
  calls.push({ method, url, body: init?.body })
  if (url.endsWith('/api/mint/starter')) return Promise.resolve(json({ available: false, picked: 'cat', roles: [] }))
  if (url.endsWith('/api/mint/pets')) return Promise.resolve(json({ pets: single ? [pet('p1', '小灰')] : [pet('p1', '小灰'), pet('p2', '布丁')] }))
  if (url.endsWith('/api/agent') && method === 'GET') {
    return Promise.resolve(json({ agent: { mainChatId: 'main-1', name: '阿噜', persona: '', activePetId: active, pet: null, state: 'idle', tool: null, reaction: null, unread: 0 }, chats: [], tasks: [] }))
  }
  if (url.endsWith('/api/agent') && method === 'PATCH') { active = JSON.parse(String(init?.body)).activePetId; return Promise.resolve(json({ agent: { activePetId: active, name: '阿噜' } })) }
  return Promise.resolve(json({}))
}

beforeEach(() => {
  calls.length = 0
  active = 'p1'
  single = false
  setCacheOwner('u1')
  vi.stubGlobal('fetch', vi.fn(stub))
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  Object.defineProperty(globalThis, 'IntersectionObserver', {
    configurable: true,
    value: class {
      constructor(private readonly callback: (entries: { isIntersecting: boolean }[]) => void) {}
      observe() {
        this.callback([{ isIntersecting: true }])
      }
      disconnect() {
        /* nothing */
      }
    },
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('changing the look', () => {
  it('marks the active pet and switches to another without renaming', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <StarterPage />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await screen.findByText('布丁')
    expect(screen.getAllByText('正在用').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByText('布丁'))
    fireEvent.click(screen.getByRole('button', { name: '换成它' }))
    await waitFor(() => {
      const patch = calls.find((call) => call.method === 'PATCH')
      expect(patch?.url).toContain('/api/agent')
      expect(JSON.parse(String(patch?.body))).toEqual({ activePetId: 'p2' })
    })
    expect(calls.some((call) => call.method === 'PATCH' && JSON.parse(String(call.body)).name !== undefined)).toBe(false)
    await waitFor(() => expect(client.getQueryData<{ agent: { activePetId: string } }>(['agent-overview'])?.agent.activePetId).toBe('p2'))
  })

  it('keeps the single pet and offers the gacha', async () => {
    single = true
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <StarterPage />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await screen.findAllByText('小灰')
    expect(screen.getByRole('link', { name: '去扭蛋' })).toBeTruthy()
    expect(screen.getAllByText('正在用').length).toBeGreaterThan(0)
  })
})
