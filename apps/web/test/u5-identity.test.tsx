// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GachaSlot } from '../src/features/pets/gacha'
import { PersonAvatar } from '../src/features/groups/group-avatar'
import { GroupPage } from '../src/features/groups/group-page'

const group = vi.hoisted(() => ({
  data: {
    group: {
      id: 'g1',
      taskId: 'task-1',
      name: '周五午饭',
      joined: true,
      muted: false,
      members: [
        { userId: 'u1', name: '我', username: 'me', image: null, agentName: '小灰', joined: true, me: true, owner: false },
        { userId: 'u2', name: '小鹿', username: 'deer', image: '/pet.png', agentName: '小鹿的小花', joined: true, me: false, owner: false },
      ],
      messages: [
        { id: 'm1', seq: 1, role: 'user', text: '我去看看', attachments: [], createdAt: '2026-12-07T00:00:00Z', mine: false, agent: false, sender: { userId: 'u2', name: '小鹿', agentName: '小鹿的小花', image: '/pet.png' }, mentions: [] },
        { id: 'm2', seq: 2, role: 'assistant', text: '我查到了', attachments: [], createdAt: '2026-12-07T00:00:01Z', mine: false, agent: true, sender: { userId: 'u2', name: '小鹿', agentName: '小鹿的小花', image: '/pet.png' }, mentions: [] },
      ],
      typing: [],
      tiers: [],
      limit: null,
    },
  },
}))

vi.mock('../src/features/groups/data', () => ({
  groupsKey: ['groups'],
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
vi.mock('../src/features/tasks/queries', () => ({ uploadToTask: async () => [], useUnreadAnchor: () => ({ firstUnreadId: null, firstUnreadSeq: null, firstUnreadRoundId: null, firstUnreadAt: null }), useConfirmRead: () => () => undefined }))
vi.mock('../src/features/groups/mention-input', () => ({
  MentionInput: ({ value, onChange, onSubmit }: { value: string; onChange: (v: string) => void; onSubmit: () => void }) => (
    <textarea aria-label="发消息" value={value} onChange={(event) => onChange(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && onSubmit()} />
  ),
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

describe('people and lulus speak differently', () => {
  it('gives a person an initial avatar and a lulu its own pet picture', async () => {
    page()
    await screen.findByText('我去看看')
    const human = document.querySelector('[data-role="user"]')!
    expect(human.querySelector('[role="img"][aria-label="小鹿"]')).toBeTruthy()
    expect(human.querySelector('img')).toBeNull()

    const lulu = document.querySelector('[data-role="agent"]')!
    expect(lulu.querySelector('img')?.getAttribute('src')).toBe('/pet.png')
    expect(lulu.querySelector('[data-ai]')).toBeTruthy()
  })

  it('keeps a person’s colour stable and distinct from another person', () => {
    const { container } = render(<><PersonAvatar name="小鹿" /><PersonAvatar name="小鹿" /><PersonAvatar name="张三" /></>)
    const [first, again, other] = Array.from(container.querySelectorAll<HTMLElement>('[role="img"]'))
    expect(first!.style.background).toBe(again!.style.background)
    expect(first!.style.background).not.toBe(other!.style.background)
  })
})

describe('person colours follow the user, not the name', () => {
  it('keeps one colour for one user id and separates two users who share a name', () => {
    const { container } = render(<><PersonAvatar name="小林" userId="u2" /><PersonAvatar name="小林改名" userId="u2" /><PersonAvatar name="小林" userId="u3" /></>)
    const [first, renamed, other] = Array.from(container.querySelectorAll<HTMLElement>('[role="img"]'))
    expect(first!.style.background).toBe(renamed!.style.background)
    expect(first!.style.background).not.toBe(other!.style.background)
  })
})

describe('potion art', () => {
  it('draws a bottle per potion instead of one shared flask', () => {
    const nod = render(<GachaSlot entry={{ id: 'nod', name: '点头药水', tier: 'common', material: false, portrait: '/same.png', clip: null, probability: 1, owned: true }} potion />)
    const spin = render(<GachaSlot entry={{ id: 'spin', name: '转圈药水', tier: 'common', material: false, portrait: '/same.png', clip: null, probability: 1, owned: true }} potion />)
    expect(nod.container.querySelector('svg')?.innerHTML).not.toBe(spin.container.querySelector('svg')?.innerHTML)
    expect(nod.container.querySelector('img')).toBeNull()
  })
})
