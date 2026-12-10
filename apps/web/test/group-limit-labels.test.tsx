// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { GroupView } from '@cellar/shared'

import { GroupSettings } from '../src/features/groups/group-settings'

const save = vi.fn()
const setTrust = vi.fn()
const limits = { data: { defaultPoints: 200, points: null, used: 0, resetsAt: Date.now() } }

const group: GroupView = {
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
  useGroupLimits: () => limits,
  useSaveGroupLimit: () => ({ mutate: save }),
  useMuteGroup: () => ({ mutate: () => undefined }),
  useTrustGroup: () => ({ mutate: setTrust, isPending: false }),
  useRenameGroup: () => ({ mutate: () => undefined }),
  useLeaveGroup: () => ({ mutate: () => undefined }),
  useAddGroupMember: () => ({ mutate: () => undefined }),
  useRemoveGroupMember: () => ({ mutate: () => undefined }),
  useTransferGroup: () => ({ mutate: () => undefined }),
}))
vi.mock('../src/features/friends/data', () => ({ useContacts: () => ({ data: { contacts: [], requests: [], outgoing: [] } }) }))

beforeEach(() => {
  save.mockReset()
  setTrust.mockReset()
  globalThis.ResizeObserver = class { observe(): void {} unobserve(): void {} disconnect(): void {} } as unknown as typeof ResizeObserver
  window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
})
afterEach(cleanup)

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GroupSettings group={group} open onOpenChange={() => undefined} inline />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return {
    low: document.querySelector('[data-testid="limit-min"]') as HTMLButtonElement,
    fallback: document.querySelector('[data-testid="limit-default"]') as HTMLButtonElement,
  }
}

describe('group trust', () => {
  it('disables trust before joining', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <GroupSettings group={{ ...group, joined: false } as GroupView} open onOpenChange={() => undefined} inline />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect((screen.getByLabelText('信任这个群') as HTMLButtonElement).disabled).toBe(true)
  })

  it('explains in a line what trusting changes', () => {
    mount()
    const note = document.getElementById(screen.getByLabelText('信任这个群').getAttribute('aria-describedby') ?? '')
    expect(note?.textContent?.trim().length).toBeGreaterThan(0)
  })

  it('turns trust on for the current member', () => {
    mount()
    fireEvent.click(screen.getByLabelText('信任这个群'))
    expect(setTrust).toHaveBeenCalledWith(true)
  })
})

describe('the group limit ladder', () => {
  it('marks the default while the group has no cap of its own', () => {
    const { low, fallback } = mount()
    expect(fallback.getAttribute('aria-pressed')).toBe('true')
    expect(low.getAttribute('aria-pressed')).toBe('false')
  })

  it('saves a picked cap and goes back to the default', () => {
    const { low, fallback } = mount()
    fireEvent.click(low)
    expect(save).toHaveBeenLastCalledWith(5, expect.anything())
    expect(low.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(fallback)
    expect(save).toHaveBeenLastCalledWith(null, expect.anything())
    expect(fallback.getAttribute('aria-pressed')).toBe('true')
    expect(low.getAttribute('aria-pressed')).toBe('false')
  })
})

describe('a member who is not the owner', () => {
  it('still sees the group name and knows what only the owner can do', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <GroupSettings group={{ ...group, owner: false }} open onOpenChange={() => undefined} inline />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(screen.getByText('周五午饭')).toBeTruthy()
    expect(screen.queryByLabelText('群名')).toBeNull()
    expect(screen.getByText(/群主能做/)).toBeTruthy()
  })
})

describe('the member rows', () => {
  it('keeps the name apart from the 我 and 群主 tags', () => {
    const mine = { ...group.members[0]!, name: '阿梅', me: true, owner: true }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <GroupSettings group={{ ...group, members: [mine] } as GroupView} open onOpenChange={() => undefined} inline />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const name = screen.getAllByText('阿梅').find((node) => node.getAttribute('role') !== 'img')
    expect(name?.textContent).toBe('阿梅')
    expect(screen.getByText('我').textContent).toBe('我')
    expect(screen.getByText('群主').textContent).toBe('群主')
  })
})

describe('member avatars', () => {
  it('tells two people who share a first character apart', () => {
    const base = group.members[0]!
    const members = [
      { ...base, userId: 'u2', name: '阿周', me: false, owner: false },
      { ...base, userId: 'u3', name: '阿梅', me: true, owner: true },
    ]
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <GroupSettings group={{ ...group, members } as GroupView} open onOpenChange={() => undefined} inline />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const zhou = screen.getByRole('img', { name: '阿周' })
    const mei = screen.getByRole('img', { name: '阿梅' })
    expect(zhou.textContent).not.toBe(mei.textContent)
    expect(zhou.style.color).not.toBe(mei.style.color)
  })
})
