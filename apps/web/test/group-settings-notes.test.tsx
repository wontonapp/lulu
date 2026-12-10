// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { GroupView } from '@cellar/shared'

import { GroupSettings } from '../src/features/groups/group-settings'

const group = {
  id: 'g1',
  taskId: 't1',
  name: '周五午饭',
  joined: true,
  muted: false,
  trusted: false,
  owner: true,
  members: [{ userId: 'u1', name: '我', username: 'me', image: null, agentName: '小灰', code: 'u1', agentCode: 'l1', owner: true, joined: true, me: true }],
  messages: [],
  typing: [],
  tiers: [5, 10, 25, 50],
  myLimit: null,
  avgPoints: 0,
} as unknown as GroupView

vi.mock('../src/features/groups/data', () => ({
  useGroupLimits: () => ({ data: { defaultPoints: 200, points: null, used: 0, resetsAt: Date.now() } }),
  useSaveGroupLimit: () => ({ mutate: () => undefined }),
  useMuteGroup: () => ({ mutate: () => undefined }),
  useTrustGroup: () => ({ mutate: () => undefined, isPending: false }),
  useRenameGroup: () => ({ mutate: () => undefined }),
  useLeaveGroup: () => ({ mutate: () => undefined }),
  useAddGroupMember: () => ({ mutate: () => undefined }),
  useRemoveGroupMember: () => ({ mutate: () => undefined }),
  useTransferGroup: () => ({ mutate: () => undefined }),
}))
vi.mock('../src/features/friends/data', () => ({ useContacts: () => ({ data: { contacts: [], requests: [], outgoing: [] } }) }))

const originalObserver = globalThis.ResizeObserver
const originalMedia = window.matchMedia

beforeEach(() => {
  globalThis.ResizeObserver = class { observe(): void {} unobserve(): void {} disconnect(): void {} } as unknown as typeof ResizeObserver
  window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
})
afterEach(() => {
  cleanup()
  globalThis.ResizeObserver = originalObserver
  window.matchMedia = originalMedia
})

it('keeps the group notes section folded until it is opened', () => {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <GroupSettings group={group} open onOpenChange={() => undefined} inline />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  // The notes box is the one folded section that holds a free-text field.
  const sections = Array.from(document.querySelectorAll('details'))
  const notes = sections.find((one) => one.querySelector('textarea'))
  expect(notes).toBeTruthy()
  expect(notes!.open).toBe(false)
})
