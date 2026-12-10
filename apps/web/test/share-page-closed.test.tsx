// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('../src/features/auth/session', () => ({ useMe: () => ({ data: null }) }))
vi.mock('../src/features/pages/page-shell', () => ({ PageShell: () => <div data-testid="shell" /> }))

import { SharePage } from '../src/features/pages/share-page'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('a 410 moves to the stopped state without mounting the page shell', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ closed: true }), { status: 410, headers: { 'content-type': 'application/json' } })))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/v/abc']}>
        <Routes><Route path="/v/:token" element={<SharePage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await waitFor(() => expect(screen.getByText('已停止分享')).toBeTruthy())
  expect(screen.queryByTestId('shell')).toBeNull()
})
