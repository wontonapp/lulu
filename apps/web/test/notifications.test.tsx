// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { NotificationTarget } from '@cellar/shared'

import { notificationPath } from '@cellar/shared'
import { BrowserNotifications, CONVERSATION_NOTICE } from '../src/features/notifications/data'
import { PushOpen } from '../src/App'
import { NotificationList } from '../src/features/notifications/notification-list'
import { NotificationsPage } from '../src/features/notifications/notifications-page'
import { setCacheOwner } from '../src/lib/query-cache'

import { findBack } from './find'
import { playNotify } from '../src/features/notifications/sound'

vi.mock('../src/features/notifications/sound', () => ({ playNotify: vi.fn() }))

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

beforeEach(() => {
  localStorage.clear()
  setCacheOwner('u1')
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

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const TARGETS: NotificationTarget[] = [
  { type: 'main' },
  { type: 'side', taskId: 't1' },
  { type: 'task', taskId: 't2' },
  { type: 'dm', taskId: 'd1' },
  { type: 'group', groupId: 'g1' },
  { type: 'group_settings', groupId: 'g1' },
  { type: 'contacts' },
  { type: 'messages' },
  { type: 'schedule', scheduleId: 's1' },
  { type: 'quota' },
  { type: 'mint_order', orderId: 'o1' },
  { type: 'pet', petId: 'p1' },
  { type: 'potions' },
  { type: 'pets' },
  { type: 'machine', machineId: 'm1' },
  { type: 'transfers' },
  { type: 'bounties' },
  { type: 'bounty', bountyId: 'b1' },
  { type: 'admin_bounty', bountyId: 'b1' },
  { type: 'none' },
]

const targetFor = (index: number): NotificationTarget => TARGETS[index % TARGETS.length]!

function feed(items: ({ target?: NotificationTarget } & Record<string, unknown>)[]) {
  items = items.map((item, index) => ({ target: targetFor(index), ...item }))
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/notifications')) {
      const scope = new URL(url, 'http://x').searchParams.get('scope')
      const rows = scope === 'system' ? items.filter((item) => !CONVERSATION_NOTICE.has(String(item.kind))) : items
      return Promise.resolve(json({ unread: rows.length, notifications: rows }))
    }
    return Promise.resolve(json({}))
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return client
}

function Location() {
  const location = useLocation()
  return <p data-testid="where">{location.pathname + location.search}</p>
}

describe('notifications', () => {
  it('shows the actor avatar and hides an empty body', async () => {
    const client = feed([{ id: 'n1', kind: 'friend_accepted', title: '小王 通过了好友申请', body: '', avatar: '/p.png', agentName: '小王', read: false, createdAt: new Date().toISOString(), taskId: null, dmId: null, groupId: null }])
    const { container } = render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <NotificationList />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await screen.findByText('小王 通过了好友申请')
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/p.png')
    expect(container.querySelectorAll('p').length).toBe(2)
  })

  it('asks the server for the notices no conversation shows', async () => {
    const client = feed([{ id: 'n4', kind: 'mint_trade', title: '小李 想和你交换', body: '', read: false, createdAt: new Date().toISOString(), taskId: null, dmId: null, groupId: null }])
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <NotificationList />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await screen.findByText('小李 想和你交换')
    const asked = vi.mocked(fetch).mock.calls.map(([input]) => new URL(String(input), 'http://x'))
    expect(asked.filter((url) => url.pathname === '/api/notifications').every((url) => url.searchParams.get('scope') === 'system')).toBe(true)
  })

  it('still rings and pops a task finish but stays quiet for a DM message', async () => {
    const seen: string[] = []
    class FakeNotice {
      onclick?: () => void
      constructor(title: string) {
        seen.push(title)
      }
      close(): void {}
    }
    vi.stubGlobal('Notification', Object.assign(FakeNotice, { permission: 'granted', requestPermission: async () => 'granted' }))
    const client = feed([
      { id: 'dm', kind: 'dm_message', target: { type: 'dm', taskId: 'd1' }, title: '小雨发来私聊', body: '', read: false, createdAt: new Date().toISOString(), taskId: 'd1', dmId: 'x', groupId: null },
      { id: 'done', kind: 'task_done', target: { type: 'task', taskId: 't1' }, title: '查完了', body: '', read: false, createdAt: new Date().toISOString(), taskId: 't1', dmId: null, groupId: null },
      { id: 'remind', kind: 'usage_reminder', target: { type: 'group', groupId: 'g1' }, title: '群里用量到八成', body: '', read: false, createdAt: new Date().toISOString(), taskId: null, dmId: null, groupId: 'g1' },
      { id: 'account-remind', kind: 'usage_reminder', target: { type: 'quota' }, title: '点数快到八成', body: '', read: false, createdAt: new Date().toISOString(), taskId: null, dmId: null, groupId: null },
      { id: 'paused', kind: 'usage_paused', target: { type: 'group', groupId: 'g1' }, title: '群里用量暂停', body: '', read: false, createdAt: new Date().toISOString(), taskId: null, dmId: null, groupId: 'g1' },
    ])
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/me']}>
          <BrowserNotifications />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await vi.waitFor(() => expect(seen.length).toBe(3))
    expect(seen).toEqual(['查完了', '群里用量到八成', '点数快到八成'])
    expect(seen).not.toContain('群里用量暂停')
    expect(playNotify).toHaveBeenCalled()
  })

  it('opens the ask card in the main chat when the notice itself is clicked', async () => {
    const client = feed([{ id: 'n8', kind: 'dm_ask_human', target: { type: 'main', messageId: 'b1' }, title: '有噜噜替你问了件事', body: '', read: false, createdAt: new Date().toISOString(), taskId: 'm1', dmId: null, groupId: 'g1' }])
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/notifications']}>
          <Routes>
            <Route path="/notifications" element={<NotificationList />} />
            <Route path="*" element={<Location />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.click(await screen.findByText('有噜噜替你问了件事'))
    expect((await screen.findByTestId('where')).textContent).toBe('/?bubble=b1')
  })

  it('opens the group a notice is about', async () => {
    const client = feed([{ id: 'n5', kind: 'group_owner', target: { type: 'group', groupId: 'g1' }, title: '你成了群主', body: '', read: false, createdAt: new Date().toISOString(), taskId: null, dmId: null, groupId: 'g1' }])
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/notifications']}>
          <Routes>
            <Route path="/notifications" element={<NotificationList />} />
            <Route path="/group/:id" element={<Location />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.click(await screen.findByText('你成了群主'))
    expect((await screen.findByTestId('where')).textContent).toContain('/group/g1')
  })

  it.each([
    ['bounty_delivered', { type: 'bounty', bountyId: 'b1', deliveryId: 'd1' }, '/bounties/b1'],
    ['bounty_admin_overdue', { type: 'admin_bounty', bountyId: 'b2' }, '/admin/bounties/b2'],
  ] as const)('opens the bounty page a %s notice is about', async (kind, target, path) => {
    const client = feed([{ id: 'n6', kind, target, title: '悬赏有动静', body: '', read: false, createdAt: new Date().toISOString(), taskId: null, dmId: null, groupId: null }])
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/notifications']}>
          <Routes>
            <Route path="/notifications" element={<NotificationList />} />
            <Route path="*" element={<Location />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.click(await screen.findByText('悬赏有动静'))
    expect((await screen.findByTestId('where')).textContent).toBe(path)
  })

  it('marks every system notice read, not only the ones on screen', async () => {
    const client = feed([{ id: 'n4', kind: 'mint_trade', title: '小李 想和你交换', body: '', read: false, createdAt: new Date().toISOString(), taskId: null, dmId: null, groupId: null }])
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/notifications']}>
          <Routes>
            <Route path="/notifications" element={<NotificationsPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await screen.findByText('小李 想和你交换')
    fireEvent.click(screen.getByRole('button', { name: /全部已读/ }))
    await vi.waitFor(() => {
      const sent = vi.mocked(fetch).mock.calls.find(([input]) => String(input).includes('/api/notifications/read'))
      expect(JSON.parse(String((sent?.[1] as RequestInit | undefined)?.body))).toEqual({ scope: 'system' })
    })
  })

  it('keeps the message page as the way back for a friend request', async () => {
    const client = feed([{ id: 'n2', kind: 'friend_request', target: { type: 'contacts' }, title: '小李 想加你好友', body: '同意后', avatar: null, agentName: '小李', read: false, createdAt: new Date().toISOString(), taskId: null, dmId: null }])
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/messages']}>
          <Routes>
            <Route path="/messages" element={<NotificationList />} />
            <Route path="/contacts" element={<Location />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.click(await screen.findByText('小李 想加你好友'))
    expect((await screen.findByTestId('where')).textContent).toBe('/contacts')
  })

  it('offers a back key on the notifications page', async () => {
    const client = feed([])
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/notifications']}>
          <Routes>
            <Route path="/notifications" element={<NotificationsPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(await findBack()).toBeTruthy()
  })
})


describe('every target opens the same place in all three paths', () => {
  it.each(TARGETS.map((target) => [JSON.stringify(target), target] as const))('list: %s', async (_name, target) => {
    const client = feed([{ id: 'n', kind: 'mint_draft', target, title: '去哪', body: '', read: false, createdAt: new Date().toISOString(), taskId: null, dmId: null, groupId: null }])
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/notifications']}>
          <Routes>
            <Route path="/notifications" element={<NotificationList />} />
            <Route path="*" element={<Location />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.click(await screen.findByText('去哪'))
    if (notificationPath(target) === null) {
      await vi.waitFor(() => expect(screen.getByText('去哪')).toBeTruthy())
      expect(screen.queryByTestId('where')).toBeNull()
    } else {
      expect((await screen.findByTestId('where')).textContent).toContain(notificationPath(target)!)
    }
  })

  it.each(TARGETS.map((target) => [JSON.stringify(target), target] as const))('browser: %s', async (_name, target) => {
    const seen: { onclick?: () => void }[] = []
    class FakeNotice {
      onclick?: () => void
      constructor() {
        seen.push(this)
      }
      close(): void {}
    }
    vi.stubGlobal('Notification', Object.assign(FakeNotice, { permission: 'granted', requestPermission: async () => 'granted' }))
    const client = feed([{ id: 'n', kind: 'mint_draft', target, title: '去哪', body: '', read: false, createdAt: new Date().toISOString(), taskId: null, dmId: null, groupId: null }])
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/me']}>
          <BrowserNotifications />
          <Routes>
            <Route path="/me" element={<Location />} />
            <Route path="*" element={<Location />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0))
    const asked = vi.mocked(fetch).mock.calls.map(([input]) => new URL(String(input), 'http://x'))
    expect(asked.filter((url) => url.pathname === '/api/notifications').every((url) => url.searchParams.get('scope') === null)).toBe(true)
    seen[0]!.onclick?.()
    if (notificationPath(target) !== null) await vi.waitFor(() => expect(screen.getByTestId('where').textContent).toContain(notificationPath(target)!))
  })
})

describe('a Web Push click stays in the SPA', () => {
  it('navigates without reloading the page', async () => {
    const bus = new EventTarget()
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: bus })
    render(
      <MemoryRouter initialEntries={['/me']}>
        <PushOpen />
        <Routes>
          <Route path="/me" element={<Location />} />
          <Route path="*" element={<Location />} />
        </Routes>
      </MemoryRouter>,
    )
    bus.dispatchEvent(new MessageEvent('message', { data: { type: 'push-open', url: new URL('/pets/p1', window.location.href).toString() } }))
    await vi.waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/pets/p1'))
  })
})

describe('focused page suppression', () => {
  it('suppresses only the notification pointing at the current page', async () => {
    vi.stubGlobal('document', Object.assign(document, { hasFocus: () => true }))
    const seen: { title?: string; onclick?: () => void }[] = []
    class FakeNotice {
      onclick?: () => void
      constructor(
        public title: string,
        _options?: unknown,
      ) {
        seen.push(this)
      }
      close(): void {}
    }
    vi.stubGlobal('Notification', Object.assign(FakeNotice, { permission: 'granted', requestPermission: async () => 'granted' }))
    const client = feed([
      { id: 'main', kind: 'agent_check', target: { type: 'main' }, title: '主对话', body: '', read: false, createdAt: new Date().toISOString(), taskId: 'm', dmId: null, groupId: null },
      { id: 'mint', kind: 'mint_draft', target: { type: 'mint_order', orderId: 'o1' }, title: '铸造', body: '', read: false, createdAt: new Date().toISOString(), taskId: null, dmId: null, groupId: null },
    ])
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/']}>
          <BrowserNotifications />
          <Routes>
            <Route path="/" element={<Location />} />
            <Route path="*" element={<Location />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await vi.waitFor(() => expect(seen.length).toBe(1))
    expect(seen[0]!.title).toBe('铸造')
    seen[0]!.onclick?.()
    await vi.waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/pets/mint/o1'))
  })

  it('sends a none target to the notifications page', async () => {
    const seen: { onclick?: () => void }[] = []
    class FakeNotice {
      onclick?: () => void
      constructor() {
        seen.push(this)
      }
      close(): void {}
    }
    vi.stubGlobal('Notification', Object.assign(FakeNotice, { permission: 'granted', requestPermission: async () => 'granted' }))
    const client = feed([{ id: 'cob', kind: 'cobuild_abuse', target: { type: 'none' }, title: '共建', body: '', read: false, createdAt: new Date().toISOString(), taskId: null, dmId: null, groupId: null }])
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/me']}>
          <BrowserNotifications />
          <Routes>
            <Route path="/me" element={<Location />} />
            <Route path="*" element={<Location />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await vi.waitFor(() => expect(seen.length).toBe(1))
    seen[0]!.onclick?.()
    await vi.waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/notifications'))
  })
})
