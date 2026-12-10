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
      typing: [] as string[],
      tiers: [],
      limit: null,
    },
  },
}))

vi.mock('../src/features/groups/data', () => ({
  groupsKey: ['groups'],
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
vi.mock('../src/features/tasks/queries', () => ({ uploadToTask: async () => [], useUnreadAnchor: () => ({ firstUnreadId: null, firstUnreadSeq: null, firstUnreadRoundId: null, firstUnreadAt: null }), useConfirmRead: () => () => undefined }))
vi.mock('../src/features/groups/mention-input', () => ({
  MentionInput: ({ value, onChange, onSubmit }: { value: string; onChange: (v: string) => void; onSubmit: () => void }) => (
    <textarea aria-label="发消息" value={value} onChange={(event) => onChange(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && onSubmit()} />
  ),
}))

beforeEach(() => {
  window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  send.mockReset()
  sessionStorage.clear()
  group.data.group.messages = []
  group.data.group.typing = []
})
afterEach(cleanup)

function tree() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/group/g1']}>
        <Routes>
          <Route path="/group/:groupId" element={<GroupPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

function page() {
  return render(tree())
}

function server(text: string, clientId: string, id: string) {
  return {
    id,
    seq: 1,
    text,
    clientId,
    role: 'user' as const,
    agent: false,
    mine: true,
    sender: { userId: 'u1', name: '我', agentName: null, image: null },
    attachments: [],
    mentions: [],
    createdAt: new Date().toISOString(),
    read: false,
  }
}

describe('a group message that fails', () => {
  it('shows at once, empties the box, and retries with the same id', async () => {
    send.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ messageId: 'm1' })
    page()
    const box = screen.getByLabelText('发消息')
    fireEvent.change(box, { target: { value: '有人吗' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))

    const failed = await screen.findByLabelText('没发出去')
    expect((box as HTMLTextAreaElement).value).toBe('')
    expect(screen.getByText('有人吗')).toBeTruthy()

    fireEvent.pointerDown(failed, { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByText('重新发送'))
    await waitFor(() => expect(screen.queryByLabelText('没发出去')).toBeNull())
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1]![0].clientId).toBe(send.mock.calls[0]![0].clientId)
  })

  it('replaces the failed bubble when the server copy with its client id arrives late', async () => {
    send.mockRejectedValueOnce(new Error('offline'))
    const view = page()
    const box = screen.getByLabelText('发消息')
    fireEvent.change(box, { target: { value: '哈哈哈哈哈哈' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await screen.findByLabelText('没发出去')

    const clientId = send.mock.calls[0]![0].clientId
    group.data.group.messages = [server('哈哈哈哈哈哈', clientId, 'srv-late')] as never
    view.rerender(tree())
    await waitFor(() => expect(screen.getAllByText('哈哈哈哈哈哈')).toHaveLength(1))
    expect(screen.queryByLabelText('没发出去')).toBeNull()
    expect(screen.getByLabelText('已送达')).toBeTruthy()
  })

  it('keeps the failed bubble when the same words are sent again', async () => {
    send.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ messageId: 'm2' })
    const view = page()
    const box = screen.getByLabelText('发消息')
    fireEvent.change(box, { target: { value: '哈哈哈哈哈哈' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await screen.findByLabelText('没发出去')

    fireEvent.change(box, { target: { value: '哈哈哈哈哈哈' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    group.data.group.messages = [server('哈哈哈哈哈哈', send.mock.calls[1]![0].clientId, 'srv-retry')] as never
    view.rerender(tree())
    await waitFor(() => expect(screen.getAllByText('哈哈哈哈哈哈')).toHaveLength(2))
    expect(screen.getByLabelText('没发出去')).toBeTruthy()
  })
})

describe('buttons of the group input', () => {
  it('send only, tracked; it wakes up with a sentence', () => {
    page()
    const button = screen.getByRole('button', { name: '发送' }) as HTMLButtonElement
    expect(screen.queryByRole('button', { name: '停止' })).toBeNull()
    expect(button.disabled).toBe(true)
    expect(button.getAttribute('data-track')).toBe('group.send')
    fireEvent.change(screen.getByLabelText('发消息'), { target: { value: '有人吗' } })
    expect(button.disabled).toBe(false)
  })

  it('while a lulu in the group is answering there is nothing to stop: send only', () => {
    group.data.group.typing = ['小灰']
    page()
    expect(screen.getByText(/小灰 正在输入/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: '停止' })).toBeNull()
    expect((screen.getByRole('button', { name: '发送' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('an attachment alone can be sent', async () => {
    send.mockResolvedValue({ messageId: 'm1' })
    URL.createObjectURL ??= () => ''
    URL.revokeObjectURL ??= () => undefined
    const view = page()
    fireEvent.change(view.container.querySelector('input[type="file"]')!, { target: { files: [new File(['x'], 'a.txt')] } })
    const button = screen.getByRole('button', { name: '发送' }) as HTMLButtonElement
    expect(button.disabled).toBe(false)
    fireEvent.click(button)
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  })
})
