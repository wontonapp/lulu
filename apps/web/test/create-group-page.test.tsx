// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CreateGroupPage } from '../src/features/groups/create-group-page'

const create = vi.fn()

vi.mock('../src/features/groups/data', () => ({
  useCreateGroup: () => ({ mutate: create, isPending: false }),
}))
vi.mock('../src/features/friends/data', () => ({
  useContacts: () => ({
    isPending: false,
    isSuccess: true,
    data: { contacts: [{ userId: 'u1', name: '小鹿', username: 'lu', image: null, status: 'accepted' }] },
  }),
}))

beforeEach(() => {
  create.mockReset()
  create.mockImplementation((_input, options: { onSuccess: (value: { groupId: string }) => void }) => options.onSuccess({ groupId: 'g1' }))
  window.matchMedia = ((query: string) => ({
    matches: query.includes('max-width: 767px'),
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
})
afterEach(cleanup)

describe('creating a group', () => {
  it('sends the picked friend and opens the new group', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/group/new']}>
          <Routes>
            <Route path="/group/new" element={<CreateGroupPage />} />
            <Route path="/group/:id" element={<div>群页</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.change(screen.getByPlaceholderText('群名，比如 周五午饭'), { target: { value: '周五午饭' } })
    fireEvent.click(screen.getByText('小鹿'))
    fireEvent.click(screen.getByRole('button', { name: '建群' }))
    expect(create).toHaveBeenCalledWith({ name: '周五午饭', memberIds: ['u1'] }, expect.anything())
    expect(await screen.findByText('群页')).toBeTruthy()
  })
})
