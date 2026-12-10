// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { TooltipProvider } from '../src/components/ui/tooltip'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CreateGroupPage } from '../src/features/groups/create-group-page'

vi.mock('../src/features/friends/data', () => ({
  useContacts: () => ({
    data: {
      contacts: [{ userId: 'u1', name: '老同事', username: 'old', image: null, status: 'accepted' }],
      requests: [],
      outgoing: [{ userId: 'u2', name: '新同事', username: 'new', image: null, status: 'pending_out' }],
    },
  }),
  useDms: () => ({ data: { dms: [] } }),
}))
vi.mock('../src/features/groups/group-list', () => ({ GroupRows: () => null }))
vi.mock('../src/features/groups/data', () => ({ useCreateGroup: () => ({ mutate: vi.fn(), isPending: false }) }))

beforeEach(() => {
  window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
})
afterEach(cleanup)

describe('the create-group picker', () => {
  it('offers a colleague whose friend request is still pending', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <MemoryRouter>
            <CreateGroupPage />
          </MemoryRouter>
        </TooltipProvider>
      </QueryClientProvider>,
    )
    expect(screen.getByText('老同事')).toBeTruthy()
    expect(screen.getByText('新同事')).toBeTruthy()
    expect(screen.getByText('还不是好友')).toBeTruthy()
  })
})
