// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GroupPage } from '../src/features/groups/group-page'

const { groupsKey } = vi.hoisted(() => ({ groupsKey: ['groups'] }))
const group = vi.hoisted(() => ({
  data: {
    group: {
      id: 'g1',
      taskId: 'task-1',
      name: '周五午饭',
      joined: true,
      muted: false,
      members: [{ userId: 'u1', name: '我', image: null, agentName: '小灰', joined: true, me: true }],
      messages: [
        {
          id: 'm1',
          seq: 1,
          role: 'assistant',
          text: '林的小灰 (lulu:u2)：@[lulu:u2] 我订好位子了',
          attachments: [],
          createdAt: new Date().toISOString(),
          mine: false,
          agent: true,
          sender: { userId: 'u2', name: '林', agentName: '林的小灰', image: null },
          mentions: [{ token: 'lulu:u2', name: '小灰', agent: true, gone: false }],
        },
      ],
      typing: [],
      tiers: [],
      limit: null,
    },
  },
}))

vi.mock('../src/features/groups/data', () => ({
  groupsKey,
  useGroup: () => group,
  useSendGroupMessage: () => ({ mutateAsync: vi.fn() }),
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
vi.mock('../src/features/tasks/queries', () => ({ uploadToTask: async () => [], useUnreadBoundary: () => null, useUnreadAnchor: () => ({ firstUnreadId: null, anchorId: null, marked: false }), useConfirmRead: () => () => undefined }))
vi.mock('../src/features/groups/mention-input', () => ({
  MentionInput: () => <textarea aria-label="发消息" />,
}))

beforeEach(() => {
  window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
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

describe('an agent line in the group', () => {
  it('drops the prompt codes and the repeated author prefix', () => {
    page()
    const bubble = screen.getByTestId('group-bubble')
    expect(bubble.textContent).not.toContain('lulu:')
    expect(bubble.textContent).not.toContain('林的小灰')
    expect(bubble.textContent).toContain('@小灰')
  })
})
