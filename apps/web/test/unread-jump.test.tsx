// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { GroupMessageView, GroupView } from '@cellar/shared'
import { DmPage } from '../src/features/friends/dm-page'
import { GroupPage } from '../src/features/groups/group-page'

import type { Round } from '../src/features/agents/model'
import { Conversation } from '../src/features/agents/conversation'
import { useUnreadJump } from '../src/features/chat/unread-jump'

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

function matchMedia(query: string) {
  return {
    matches: query.includes('max-width: 767px'),
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  }
}

beforeEach(() => {
  window.matchMedia = matchMedia as unknown as typeof window.matchMedia
  Element.prototype.scrollTo = () => undefined
  Element.prototype.scrollIntoView = () => undefined
  globalThis.requestAnimationFrame = ((run: FrameRequestCallback) => setTimeout(() => run(0), 0) as unknown as number)
  globalThis.IntersectionObserver = class {
    root = null
    rootMargin = ''
    thresholds = []
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
    takeRecords(): [] { return [] }
  } as unknown as typeof IntersectionObserver
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(json({}))))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const round = (id: string): Round => ({
  id,
  at: `2026-12-06T00:00:0${id.slice(1)}.000Z`,
  user: { text: `第 ${id.slice(1)} 句`, attachments: [] },
  process: null,
  status: 'done',
  bubbles: [{ kind: 'text', text: `回答 ${id.slice(1)}` }],
  tasks: [],
})

function conversation(rounds: Round[], firstUnreadRoundId: string | null, unread: number) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
    <MemoryRouter>
    <Conversation
      name="噜噜"
      portrait={null}
      state="idle"
      clip={null}
      rounds={rounds}
      liveRoundId={null}
      running={false}
      ask={null}
      sideChats={[]}
      onOpenPage={() => undefined}
      onAnswer={async () => undefined}
      onStop={() => undefined}
      onSend={async () => undefined}
      unread={unread}
      firstUnreadRoundId={firstUnreadRoundId}
    />
    </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('main conversation unread jump', () => {
  it('shows the count and puts the divider above the first unread round', async () => {
    const rounds = ['r1', 'r2', 'r3', 'r4', 'r5'].map(round)
    conversation(rounds, 'r4', 2)
    expect(screen.getByText('2 条未读')).toBeTruthy()
    expect(screen.queryByText('以下是新消息')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /2 条未读/ }))
    const divider = await screen.findByText('以下是新消息')
    const anchor = document.querySelector('[data-unread-anchor="r4"]')
    expect(anchor).toBeTruthy()
    expect(divider.compareDocumentPosition(anchor!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

const groupMessage = (id: string, seq: number, text: string, mine = false): GroupMessageView => ({
  id,
  seq,
  role: 'user',
  text,
  attachments: [],
  createdAt: new Date(2026, 11, 6, 0, 0, seq).toISOString(),
  mine,
  agent: false,
  sender: { userId: mine ? 'me' : 'bob', name: mine ? '我' : '小明', agentName: null, image: null },
  mentions: [],
})

const groupView = (messages: GroupMessageView[], firstUnreadId: string | null, unread: number): GroupView => ({
  id: 'g1',
  taskId: 't1',
  name: '周五午饭',
  ownerId: 'bob',
  owner: false,
  joined: true,
  muted: false,
  members: [
    { userId: 'me', name: '我', username: 'me', joined: true, agentName: '我的 Agent', code: 'user:me', agentCode: 'lulu:me', image: null, owner: false, me: true },
    { userId: 'bob', name: '小明', username: 'bob', joined: true, agentName: '小明的 Agent', code: 'user:bob', agentCode: 'lulu:bob', image: null, owner: true, me: false },
  ],
  myLimit: null,
  avgPoints: 1,
  tiers: [5],
  typing: [],
  readAt: Date.now() - 60_000,
  unread,
  firstUnreadId,
  messages,
})

function mountGroup(page: { group: GroupView; older?: GroupMessageView[] }) {
  const calls: string[] = []
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    const url = String(input)
    calls.push(url)
    if (url.includes('/messages')) return Promise.resolve(json({ messages: page.older ?? [] }))
    if (url.includes('/api/groups/g1')) return Promise.resolve(json({ group: page.group }))
    return Promise.resolve(json({}))
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/group/g1']}>
        <Routes>
          <Route path="/group/:groupId" element={<GroupPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return calls
}


describe('group unread jump', () => {
  it('shows the capsule and marks the first unread message', async () => {
    const messages = [groupMessage('m4', 4, '四'), groupMessage('m5', 5, '五', true), groupMessage('m6', 6, '六')]
    mountGroup({ group: groupView(messages, 'm4', 2) })
    expect(await screen.findByText('2 条未读')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /2 条未读/ }))
    const divider = await screen.findByText('以下是新消息')
    const anchor = document.querySelector('[data-unread-anchor="m4"]')
    expect(anchor).toBeTruthy()
    expect(divider.compareDocumentPosition(anchor!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('loads an older page before jumping when the first unread fell out of the window', async () => {
    const messages = [groupMessage('m6', 6, '六'), groupMessage('m7', 7, '七')]
    const calls = mountGroup({ group: groupView(messages, 'm3', 4), older: [groupMessage('m3', 3, '三'), groupMessage('m4', 4, '四'), groupMessage('m5', 5, '五')] })
    expect(await screen.findByText('4 条未读')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /4 条未读/ }))
    await screen.findByText('以下是新消息')
    expect(calls.some((url) => url.includes('/api/groups/g1/messages?before=6'))).toBe(true)
    expect(document.querySelector('[data-unread-anchor="m3"]')).toBeTruthy()
  })
})

describe('unread marker', () => {
  it('stays after the view is marked read and the count clears', async () => {
    const host = document.createElement('div')
    const item = document.createElement('div')
    item.dataset.unreadAnchor = 'r2'
    host.append(item)
    document.body.append(host)
    const viewport = { current: host }
    const { result, rerender } = renderHook(
      (props: { count: number; anchorId: string | null }) => useUnreadJump({ count: props.count, anchorId: props.anchorId, viewport, loadAnchor: async () => undefined }),
      { initialProps: { count: 1, anchorId: 'r2' } as { count: number; anchorId: string | null } },
    )
    await result.current.reveal()
    await waitFor(() => expect(result.current.marked).toBe(true))
    rerender({ count: 0, anchorId: 'r2' })
    expect(result.current.marked).toBe(true)
  })
})

describe('dm unread jump', () => {
  it('shows the capsule and keeps my own lines out of the marker', async () => {
    const messages = [
      { id: 'd4', seq: 4, role: 'user' as const, text: '在吗', attachments: [], createdAt: new Date().toISOString(), mine: false, agent: false, agentName: null },
      { id: 'd5', seq: 5, role: 'user' as const, text: '我在', attachments: [], createdAt: new Date().toISOString(), mine: true, agent: false, agentName: null },
    ]
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/dms/t1') && !url.includes('/messages')) {
        return Promise.resolve(json({
          dm: {
            id: 'd1',
            taskId: 't1',
            peer: { userId: 'u2', name: '同事', username: 'mate', image: null, humanButton: 'always' },
            takeoverUntil: 0,
            humanAsked: false,
            peerTakeover: false,
            introSeen: true,
            typing: false,
            typingName: null,
            mayAskHuman: false,
            readAt: Date.now() - 60_000,
            unread: 1,
            firstUnreadId: 'd4',
            messages,
          },
        }))
      }
      return Promise.resolve(json({}))
    }))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/dm/t1']}>
          <Routes>
            <Route path="/dm/:taskId" element={<DmPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(await screen.findByText('1 条未读')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /1 条未读/ }))
    const divider = await screen.findByText('以下是新消息')
    const anchor = document.querySelector('[data-unread-anchor="d4"]')
    expect(anchor).toBeTruthy()
    expect(divider.compareDocumentPosition(anchor!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})
