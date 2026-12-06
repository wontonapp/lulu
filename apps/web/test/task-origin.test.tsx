// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TasksPage } from '../src/features/tasks/tasks-page'

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

beforeEach(() => {
  Element.prototype.scrollTo = (() => undefined) as Element['scrollTo']
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
    if (url.includes('/api/tasks')) return Promise.resolve(json({ tasks: [{ id: 't1', title: '一件事', status: 'done', createdAt: 1, updatedAt: 1 }] }))
    if (url.endsWith('/api/agent')) return Promise.resolve(json({ agent: { name: '三花', pet: null }, tasks: [] }))
    if (url.endsWith('/api/auth/me')) return Promise.resolve(json({ user: { id: 'u1', username: 'ada', displayName: '阿达' } }))
    if (url.endsWith('/api/contacts')) return Promise.resolve(json({ contacts: [], requests: [] }))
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

function Probe() {
  return <span data-testid="from">{(useLocation().state as { tab?: string } | null)?.tab ?? 'none'}</span>
}

describe('task links from 我的', () => {
  it('carry the me tab so the task detail keeps it lit', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/tasks']}>
          <Routes>
            <Route path="/tasks" element={<TasksPage />} />
            <Route path="/t/:id" element={<Probe />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.click(await screen.findByText('一件事'))
    expect(screen.getByTestId('from').textContent).toBe('me')
  })
})
