// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MobileTabs } from '../src/features/agents/shell'

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
let pet: { id: string; name: string; portrait: string; portraitSmall: string } | null = null
let requests = 0
let tasks: { id: string; status: string }[] = []

beforeEach(() => {
  pet = { id: 'p1', name: '三花', portrait: '/p.png', portraitSmall: '/p-small.png' }
  requests = 0
  tasks = []
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
    if (url.endsWith('/api/agent')) return Promise.resolve(json({ agent: { name: '三花', pet }, tasks }))
    if (url.endsWith('/api/auth/me')) return Promise.resolve(json({ user: { id: 'u1', username: 'ada', displayName: '阿达' } }))
    if (url.endsWith('/api/contacts')) return Promise.resolve(json({ contacts: [], requests: Array.from({ length: requests }, (_, index) => ({ userId: String(index) })), outgoing: [], blockedBy: [] }))
    if (url.endsWith('/api/dms')) return Promise.resolve(json({ dms: [] }))
    if (url.includes('/api/groups')) return Promise.resolve(json({ groups: [], invites: [] }))
    return Promise.resolve(json({}))
  }))
  window.matchMedia = ((query: string) => ({ matches: query.includes('max-width: 767px'), media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function mount(active: 'chat' | 'me' | 'messages' = 'chat') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><MemoryRouter><MobileTabs active={active} /></MemoryRouter></QueryClientProvider>)
}

describe('the phone bottom bar', () => {
  it('keeps only messages, the talk and me, in that order', async () => {
    mount()
    const links = await waitFor(() => {
      const found = screen.getByRole('navigation').querySelectorAll('a')
      expect(found).toHaveLength(3)
      return found
    })
    expect(Array.from(links).map((link) => link.getAttribute('href'))).toEqual(['/messages', '/', '/me'])
    expect(screen.getByRole('link', { name: /^我的/ }).textContent).toContain('我的')
  })

  it('uses the current lulu picture on the talk entry', async () => {
    mount()
    await waitFor(() => expect(screen.getAllByRole('link')[1]!.querySelector('img')?.getAttribute('src')).toBe('/p-small.png'))
  })

  it('draws the lulu placeholder when the picture is missing', async () => {
    pet = null
    mount()
    await waitFor(() => expect(screen.getAllByRole('link')).toHaveLength(3))
    const talk = screen.getAllByRole('link')[1]!
    expect(talk.querySelector('img')).toBeNull()
    expect(talk.querySelector('[role="img"]')).toBeTruthy()
  })

  it('shows the me entry as a fixed icon, not a name initial', async () => {
    mount()
    const me = await screen.findByRole('link', { name: /^我的/ })
    expect(me.querySelector('svg')).toBeTruthy()
    expect(me.textContent).not.toContain('阿')
  })

  it('marks the current entry for screen readers', async () => {
    mount('me')
    const me = await screen.findByRole('link', { name: /^我的/ })
    expect(me.getAttribute('aria-current')).toBe('page')
    expect(screen.getByRole('link', { name: /消息/ }).getAttribute('aria-current')).toBeNull()
  })

  it('badges unread messages and marks a waiting lulu', async () => {
    requests = 2
    tasks = [{ id: 't1', status: 'waiting_user' }]
    mount()
    const messages = await screen.findByRole('link', { name: /消息，2 条未读/ })
    expect(messages.querySelector('.bg-unread')?.textContent).toBe('2')
    await waitFor(() => expect(screen.getByLabelText('在等你')).toBeTruthy())
  })
})
