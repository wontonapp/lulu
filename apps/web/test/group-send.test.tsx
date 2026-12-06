// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GroupPage } from '../src/features/groups/group-page'

const send = vi.hoisted(() => vi.fn())
const group = vi.hoisted(() => ({
  data: {
    group: {
      id: 'g1',
      taskId: 'task-1',
      name: '周五午饭',
      joined: true,
      muted: false,
      members: [{ userId: 'u1', name: '我', image: null, agentName: '小灰', joined: true, me: true }],
      messages: [],
      typing: [],
      tiers: [],
      limit: null,
    },
  },
}))

vi.mock('../src/features/groups/data', () => ({
  useGroup: () => group,
  useSendGroupMessage: () => ({ mutateAsync: send }),
  useMuteGroup: () => ({ mutate: () => undefined }),
  useJoinGroup: () => ({ mutate: () => undefined }),
  useLeaveGroup: () => ({ mutate: () => undefined }),
  useTransferGroup: () => ({ mutate: () => undefined }),
  useRenameGroup: () => ({ mutate: () => undefined }),
  useAddGroupMember: () => ({ mutate: () => undefined }),
  useRemoveGroupMember: () => ({ mutate: () => undefined }),
  useGroupLimits: () => ({ data: undefined }),
  useSaveGroupLimit: () => ({ mutate: () => undefined }),
}))
vi.mock('../src/features/agents/rail-shell', () => ({ RailShell: ({ children }: { children: React.ReactNode }) => children }))
vi.mock('../src/features/tasks/queries', () => ({ uploadToTask: async () => [], useUnreadBoundary: () => null }))
vi.mock('../src/features/groups/mention-input', () => ({
  MentionInput: ({ value, onChange, onSubmit }: { value: string; onChange: (v: string) => void; onSubmit: () => void }) => (
    <textarea aria-label="发消息" value={value} onChange={(event) => onChange(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && onSubmit()} />
  ),
}))

beforeEach(() => {
  window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  send.mockReset()
  sessionStorage.clear()
})
afterEach(cleanup)

function page() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/group/g1']}>
        <Routes>
          <Route path="/group/:groupId" element={<GroupPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('a group message that fails', () => {
  it('shows at once, empties the box, and retries with the same id', async () => {
    send.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined)
    page()
    const box = screen.getByLabelText('发消息')
    fireEvent.change(box, { target: { value: '有人吗' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))

    await screen.findByText('还没发出去 · 重试').catch((error) => { console.log('BODY', document.body.textContent); throw error })
    expect((box as HTMLTextAreaElement).value).toBe('')
    expect(screen.getByText('有人吗')).toBeTruthy()

    fireEvent.click(screen.getByText('还没发出去 · 重试'))
    await waitFor(() => expect(screen.queryByText('还没发出去 · 重试')).toBeNull())
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1]![0].clientId).toBe(send.mock.calls[0]![0].clientId)
  })
})
