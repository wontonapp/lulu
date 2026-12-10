// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GroupPage } from '../src/features/groups/group-page'

const { groupsKey, groupSend } = vi.hoisted(() => ({ groupsKey: ['groups'], groupSend: { run: () => new Promise(() => undefined) as Promise<unknown> } }))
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
        { id: 'm2', seq: 2, role: 'user', text: '', attachments: ['uploads/p.png'], createdAt: new Date().toISOString(), mine: true, agent: false, sender: { userId: 'u1', name: '我', agentName: '小灰', image: null }, mentions: [] },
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
  useSendGroupMessage: () => ({ mutateAsync: () => groupSend.run() }),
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
  groupSend.run = () => new Promise(() => undefined)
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

describe('a picture in the group', () => {
  it('stands alone with its time and no empty bubble', () => {
    page()
    const image = document.querySelector('[data-image-message]') as HTMLElement
    expect(image).toBeTruthy()
    expect(image.querySelector('time')).toBeTruthy()
    expect(image.closest('[data-testid="group-message"]')?.querySelector('[data-testid="group-bubble"]')).toBeNull()
  })
})

describe('pictures on their way to the group', () => {
  it('take the picture row without an empty bubble', async () => {
    page()
    const input = document.querySelector('input[type=file]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['x'], 'p.png', { type: 'image/png' })] } })
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    await waitFor(() => expect(document.querySelector('[data-pending]')).toBeTruthy())
    const pending = document.querySelector('[data-pending]') as HTMLElement
    expect(pending.querySelector('[role=group]')).toBeTruthy()
    expect(pending.querySelector('[data-bubble]')).toBeNull()
  })
})

describe('a picture that cannot go to the group', () => {
  it('shows one failure action without an empty bubble and retries or deletes', async () => {
    let attempts = 0
    groupSend.run = async () => { attempts += 1; throw new Error('断网') }
    page()
    const input = document.querySelector('input[type=file]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['x'], 'p.png', { type: 'image/png' })] } })
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    await screen.findByRole('button', { name: '没发出去' })
    expect(document.querySelectorAll('[data-pending] [aria-label="没发出去"]')).toHaveLength(1)
    expect(document.querySelector('[data-pending] [data-bubble]')).toBeNull()
    fireEvent.pointerDown(screen.getByRole('button', { name: '没发出去' }), { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByText('重新发送'))
    await waitFor(() => expect(attempts).toBe(2))
    fireEvent.pointerDown(await screen.findByRole('button', { name: '没发出去' }), { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByText('删除'))
    await waitFor(() => expect(document.querySelector('[data-pending]')).toBeNull())
  })
})
