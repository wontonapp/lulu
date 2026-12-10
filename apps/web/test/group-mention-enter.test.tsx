// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GroupPage } from '../src/features/groups/group-page'

const send = vi.hoisted(() => vi.fn(async () => ({ messageId: 'm1' })))
const group = vi.hoisted(() => ({
  data: {
    group: {
      id: 'g1',
      taskId: 'task-1',
      name: '周五午饭',
      joined: true,
      muted: false,
      members: [
        { userId: 'u2', name: '阿木', image: null, agentName: '小白', joined: true, me: false },
        { userId: 'u1', name: '我', image: null, agentName: '小灰', joined: true, me: true },
      ],
      messages: [],
      typing: [],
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
vi.mock('../src/features/tasks/queries', () => ({ uploadToTask: async () => [], useUnreadAnchor: () => ({ firstUnreadId: null, firstUnreadSeq: null }), useConfirmRead: () => () => undefined }))

beforeEach(() => {
  window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  send.mockClear()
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

describe('the real group composer', () => {
  it('sends and clears the DOM when Enter lands before the empty text state updates', async () => {
    page()
    await waitFor(() => expect(document.querySelector('[contenteditable]')).toBeTruthy())
    const box = document.querySelector('[contenteditable]') as HTMLElement
    box.textContent = '有人吗'
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expect((send.mock.calls[0] as unknown[])[0]).toMatchObject({ text: '有人吗' })
    await waitFor(() => expect(box.textContent).toBe(''))
  })

  it('on a phone, opening the group leaves the box alone until it is tapped', async () => {
    window.matchMedia = ((query: string) => ({ matches: query.includes('max-width'), media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
    window.getSelection()?.removeAllRanges()
    page()
    await waitFor(() => expect(document.querySelector('[contenteditable]')).toBeTruthy())
    const box = document.querySelector('[contenteditable]') as HTMLElement
    // A caret inside the box is what focuses it and brings up a phone's keyboard.
    expect(box.contains(window.getSelection()?.anchorNode ?? null)).toBe(false)
    expect(document.activeElement).not.toBe(box)
  })

  it('lists my own Lulu first when @ opens the list', async () => {
    page()
    await waitFor(() => expect(document.querySelector('[contenteditable]')).toBeTruthy())
    const box = document.querySelector('[contenteditable]') as HTMLElement
    box.focus()
    box.textContent = '@'
    const caret = document.createRange()
    caret.selectNodeContents(box)
    caret.collapse(false)
    window.getSelection()?.removeAllRanges()
    window.getSelection()?.addRange(caret)
    fireEvent.input(box)
    const [first] = await screen.findAllByRole('option')
    expect(first!.textContent).toMatch(/小灰$/)
    expect(first!.getAttribute('aria-selected')).toBe('true')
  })
})
