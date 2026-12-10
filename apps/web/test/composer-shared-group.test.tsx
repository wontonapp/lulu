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
      members: [{ userId: 'u1', name: '我', image: null, agentName: '小灰', joined: true, me: true }],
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

function media(mobile: boolean): void {
  window.matchMedia = ((query: string) => ({ matches: mobile && query.includes('max-width'), media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ user: { id: 'u1' } }), { status: 200, headers: { 'content-type': 'application/json' } })))
  send.mockClear()
  sessionStorage.clear()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function tree() {
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/group/g1']}>
        <Routes>
          <Route path="/group/:groupId" element={<GroupPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
}


/** True once some value in sessionStorage holds the text: the draft was saved, so the account is known. */
function stored(text: string): boolean {
  for (let i = 0; i < sessionStorage.length; i += 1) {
    if (sessionStorage.getItem(sessionStorage.key(i)!)?.includes(text)) return true
  }
  return false
}

const input = async () => (await screen.findByRole('textbox')) as HTMLElement

describe('group chat input', () => {
  it('on a computer the box has the cursor when the group opens; on a phone it does not', async () => {
    media(false)
    const desktop = render(tree())
    const box = await input()
    await waitFor(() => expect(document.activeElement).toBe(box))
    desktop.unmount()
    window.getSelection()?.removeAllRanges()
    media(true)
    render(tree())
    const phone = await input()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(document.activeElement).not.toBe(phone)
  })

  it('an unsent line is still there after leaving and coming back', async () => {
    media(false)
    const first = render(tree())
    const box = await input()
    box.textContent = '带伞'
    fireEvent.input(box)
    await waitFor(() => expect(stored('带伞')).toBe(true))
    first.unmount()
    render(tree())
    await waitFor(async () => expect((await input()).textContent).toBe('带伞'))
  })
})
