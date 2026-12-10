// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ThreadMessageLike } from '@assistant-ui/react'
import { act, cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react'
import type { ReactElement } from 'react'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DmView, GroupMessageView, GroupView } from '@cellar/shared'

import { TooltipProvider } from '../src/components/ui/tooltip'
import type { Round } from '../src/features/agents/model'
import { Conversation } from '../src/features/agents/conversation'
import { TaskContext, type TaskContextValue } from '../src/features/chat/task-context'
import { Thread } from '../src/features/chat/thread'
import { useUnreadJump } from '../src/features/chat/unread-jump'
import { DmPage } from '../src/features/friends/dm-page'
import { GroupPage } from '../src/features/groups/group-page'
import { setCacheOwner } from '../src/lib/query-cache'
import { EMPTY_VIEW } from '../src/lib/task-view'

vi.mock('../src/features/chat/read-water/settings', () => ({ useWaterEnabled: () => false }))

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

// Where the first unread item sits, in viewport pixels. jsdom has no layout.
const layout = { anchor: [100, 140] as [number, number] }
const IN_VIEW: [number, number] = [100, 140]
const ABOVE: [number, number] = [-40, 0]

const capsule = () => document.querySelector('[data-unread-capsule]')
const divider = () => document.querySelector('[data-unread-divider]')
const settle = (ms = 250) => act(async () => { await new Promise((done) => setTimeout(done, ms)) })

let sawPill = false
let watcher: MutationObserver | null = null

beforeEach(() => {
  setCacheOwner('u1', true)
  sawPill = false
  layout.anchor = IN_VIEW
  window.matchMedia = ((query: string) => ({ matches: query.includes('max-width: 767px'), media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  Element.prototype.scrollTo = () => undefined
  // Stubbed as a pair: a frame the hook cancels on unmount must really stop, or it fires
  // after the environment is torn down and the whole run fails on an unhandled error.
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => setTimeout(() => run(0), 0) as unknown as number)
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  Element.prototype.getBoundingClientRect = function geometry(this: Element) {
    const el = this as HTMLElement
    const box = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 390, width: 390, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect
    if (el.dataset.unreadAnchor) return box(...layout.anchor)
    if (el.hasAttribute('data-unread-divider')) return box(layout.anchor[0] - 16, layout.anchor[0])
    if (el.dataset.conversation || el.hasAttribute('data-thread-viewport') || el.dataset.dmThread || el.dataset.groupThread) return box(0, 800)
    return box(0, 40)
  }
  globalThis.IntersectionObserver = class {
    root = null
    rootMargin = ''
    thresholds = []
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
    takeRecords(): [] { return [] }
  } as unknown as typeof IntersectionObserver
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} })
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(json({}))))
  watcher = new MutationObserver(() => { if (capsule()) sawPill = true })
  watcher.observe(document.body, { childList: true, subtree: true })
})

afterEach(() => {
  watcher?.disconnect()
  cleanup()
  vi.unstubAllGlobals()
})

// --- the five pages -------------------------------------------------------

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })

function taskContext(taskId: string): TaskContextValue {
  return { taskId, view: EMPTY_VIEW, replaying: false, running: false, projectId: null, canSaveToProject: false, openSurface: () => undefined, answer: async () => undefined, mintPreview: async () => false, saveToProject: async () => undefined, toMain: async () => undefined, canToMain: false, retryDelivery: async () => undefined, install: async () => 'ok', pet: null } as TaskContextValue
}

const threadMessages = (): ThreadMessageLike[] => {
  const at = new Date(2026, 11, 9, 8, 0)
  return [
    { id: 'u-1', role: 'user', content: [{ type: 'text', text: '汇总一下' }], createdAt: at, metadata: { custom: { attachments: [], picks: [], reactions: [], messageIds: ['u1'], read: true } } },
    { id: 'a-1', role: 'assistant', content: [{ type: 'text', text: '汇总好了' }], createdAt: at, metadata: { custom: { messageIds: ['m1'], seq: 2 } } },
  ]
}

// Side chats and task pages are both this thread; the workspace route only picks the id.
function threadPage(key: string, unread: boolean) {
  return (
    <QueryClientProvider client={client()}>
      <TooltipProvider>
        <TaskContext.Provider value={taskContext(key)}>
          <Thread messages={threadMessages()} working={false} placeholder="input" onSend={async () => undefined} draftKey={key} unread={unread ? 1 : 0} firstUnreadId={unread ? 'm1' : null} onSeen={() => undefined} />
        </TaskContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>
  )
}

const round = (id: string, seq: number): Round => ({
  id,
  seq,
  at: `2026-12-09T00:00:0${seq}.000Z`,
  user: { id: `u-${seq}`, text: `第 ${seq} 句`, attachments: [], reactions: [] },
  process: null,
  status: 'done',
  bubbles: [{ kind: 'text', text: `回答 ${seq}` }],
  tasks: [],
})

function mainPage(key: string, unread: boolean) {
  const rounds = [1, 2, 3].map((seq) => round(`r${seq}`, seq))
  return (
    <QueryClientProvider client={client()}>
      <MemoryRouter>
        <Conversation name="噜噜" taskId={key} portrait={null} state="idle" clip={null} rounds={rounds} liveRoundId={null} running={false} ask={null} sideChats={[]} onOpenPage={() => undefined} onAnswer={async () => undefined} onStop={() => undefined} onSend={async () => undefined} unread={unread ? 1 : 0} firstUnreadRoundId={unread ? 'r3' : null} onSeen={() => undefined} />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

const peerLine = (id: string, seq: number, mine = false) => ({ id, seq, role: 'user' as const, text: `第 ${seq} 句`, attachments: [], reactions: [], createdAt: new Date(2026, 11, 9, 0, 0, seq).toISOString(), mine, agent: false, agentName: null })

const dmView = (): DmView => ({
  id: 'd1', taskId: 't1', peer: { userId: 'u2', name: '同事', username: 'mate', image: null, humanButton: 'all' }, takeoverUntil: 0, humanAsked: false, peerTakeover: false, peerTakeoverUntil: 0, introSeen: true, typing: false, typingName: null, mayAskHuman: false, trusted: false, statusNotes: [], readSeq: 3, unread: 1, firstUnreadId: 'd4', firstUnreadSeq: 4,
  messages: [peerLine('d4', 4), peerLine('d5', 5, true)],
})

const groupLine = (id: string, seq: number, mine = false): GroupMessageView => ({ ...peerLine(id, seq, mine), sender: { userId: mine ? 'me' : 'bob', name: mine ? '我' : '小明', agentName: null, image: null }, mentions: [] }) as GroupMessageView

const groupView = (): GroupView => ({
  id: 'g1', taskId: 't1', name: '周五午饭', ownerId: 'bob', owner: false, joined: true, muted: false, trusted: false, statusNotes: [],
  members: [
    { userId: 'me', name: '我', username: 'me', joined: true, agentName: '我的噜噜', code: 'user:me', agentCode: 'lulu:me', image: null, owner: false, me: true },
    { userId: 'bob', name: '小明', username: 'bob', joined: true, agentName: '小明的噜噜', code: 'user:bob', agentCode: 'lulu:bob', image: null, owner: true, me: false },
  ],
  myLimit: null, avgPoints: 1, tiers: [5], typing: [], readSeq: 3, unread: 1, firstUnreadId: 'g4', firstUnreadSeq: 4,
  messages: [groupLine('g4', 4), groupLine('g5', 5, true)],
}) as GroupView

function stubChats(delay = 0): void {
  const later = <T,>(value: T) => new Promise<T>((done) => setTimeout(() => done(value), delay))
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/dms/t1') && !url.includes('/messages')) return later(json({ dm: dmView() }))
    if (url.includes('/api/groups/g1') && !url.includes('/messages')) return later(json({ group: groupView() }))
    return Promise.resolve(json({}))
  }))
}

interface Page {
  name: string
  anchor: string
  /** Opens the page with the unread already known at the first paint. */
  open: () => ReturnType<typeof render>
  /** Opens the page and lets the unread arrive while it is still measuring. */
  openMeasuring: () => Promise<void>
  /** Arrives from another chat, the way a tap on a notification does. */
  openFromElsewhere: () => Promise<void>
}

function routed(pattern: string, path: string, element: ReactElement, from: string) {
  function Start() {
    const go = useNavigate()
    return <button onClick={() => go(path)}>go</button>
  }
  return render(
    <QueryClientProvider client={client()}>
      <MemoryRouter initialEntries={[from]}>
        <Routes>
          <Route path="/" element={<Start />} />
          <Route path={pattern} element={element} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const pages: Page[] = [
  {
    name: 'side chat and task page (thread)',
    anchor: 'm1',
    open: () => render(threadPage('chat-b', true)),
    openMeasuring: async () => {
      const mounted = render(threadPage('chat-b', false))
      await settle(40)
      mounted.rerender(threadPage('chat-b', true))
    },
    openFromElsewhere: async () => {
      const mounted = render(threadPage('chat-a', false))
      await settle(40)
      mounted.rerender(threadPage('chat-b', true))
    },
  },
  {
    name: 'main conversation',
    anchor: 'r3',
    open: () => render(mainPage('chat-b', true)),
    openMeasuring: async () => {
      const mounted = render(mainPage('chat-b', false))
      await settle(40)
      mounted.rerender(mainPage('chat-b', true))
    },
    openFromElsewhere: async () => {
      const mounted = render(mainPage('chat-a', false))
      await settle(40)
      mounted.rerender(mainPage('chat-b', true))
    },
  },
  {
    name: 'direct message',
    anchor: 'd4',
    open: () => { stubChats(); return routed('/dm/:taskId', '/dm/t1', <DmPage />, '/dm/t1') },
    openMeasuring: async () => { stubChats(120); routed('/dm/:taskId', '/dm/t1', <DmPage />, '/dm/t1') },
    openFromElsewhere: async () => {
      stubChats()
      routed('/dm/:taskId', '/dm/t1', <DmPage />, '/')
      fireEvent.click(document.querySelector('button')!)
    },
  },
  {
    name: 'group chat',
    anchor: 'g4',
    open: () => { stubChats(); return routed('/group/:groupId', '/group/g1', <GroupPage />, '/group/g1') },
    openMeasuring: async () => { stubChats(120); routed('/group/:groupId', '/group/g1', <GroupPage />, '/group/g1') },
    openFromElsewhere: async () => {
      stubChats()
      routed('/group/:groupId', '/group/g1', <GroupPage />, '/')
      fireEvent.click(document.querySelector('button')!)
    },
  },
]

const goBackground = (): void => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
  document.dispatchEvent(new Event('visibilitychange'))
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  document.dispatchEvent(new Event('visibilitychange'))
}

describe.each(pages)('unread pill on the $name', (page) => {
  const entries: Array<[string, () => Promise<void>]> = [
    ['opened directly', async () => { page.open(); await settle() }],
    ['opened while still measuring', async () => { await page.openMeasuring(); await settle(400) }],
    ['back from the background', async () => { page.open(); await settle(); goBackground(); await settle() }],
    ['arriving from a notification', async () => { await page.openFromElsewhere(); await settle(400) }],
  ]

  it.each(entries)('never shows when the unread is on screen: %s', async (_name, enter) => {
    layout.anchor = IN_VIEW
    await enter()
    expect(document.querySelector(`[data-unread-anchor="${page.anchor}"]`)).not.toBeNull()
    expect(sawPill).toBe(false)
    expect(capsule()).toBeNull()
    expect(divider()).toBeNull()
  })

  it.each(entries.filter(([name]) => name !== 'back from the background'))('shows when the first unread is above, and a tap lands on it: %s', async (_name, enter) => {
    layout.anchor = ABOVE
    await enter()
    const pill = await waitFor(() => {
      const found = capsule()
      expect(found).not.toBeNull()
      return found!
    }, { timeout: 3_000 })
    fireEvent.click(pill)
    await waitFor(() => expect(divider()).not.toBeNull(), { timeout: 3_000 })
    expect(capsule()).toBeNull()
  })
})

// --- the rule itself ------------------------------------------------------

describe('when the pill may show', () => {
  function list(): HTMLElement {
    const root = document.createElement('div')
    root.setAttribute('data-thread-viewport', '')
    const node = document.createElement('div')
    node.dataset.unreadAnchor = 'u1'
    root.append(node)
    document.body.append(root)
    return root
  }

  it('waits for the first measurement instead of flashing and leaving', async () => {
    layout.anchor = IN_VIEW
    const root = list()
    const shown: boolean[] = []
    renderHook(() => {
      const jump = useUnreadJump({ count: 1, anchorId: 'u1', viewport: { current: root }, loadAnchor: async () => undefined })
      shown.push(jump.visible)
      return jump
    })
    expect(shown).not.toContain(true)
    await settle()
    expect(shown).not.toContain(true)
  })

  it('does not flash for a row that renders a moment after the first measurement', async () => {
    // Timers are fake so the "moment" is exact and a slow machine cannot stretch it.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const root = document.createElement('div')
      root.setAttribute('data-thread-viewport', '')
      document.body.append(root)
      layout.anchor = IN_VIEW
      const shown: boolean[] = []
      const { result } = renderHook(() => {
        const jump = useUnreadJump({ count: 1, anchorId: 'u1', viewport: { current: root }, loadAnchor: async () => undefined })
        shown.push(jump.visible)
        return jump
      })
      await act(async () => { await vi.advanceTimersByTimeAsync(60) })
      const node = document.createElement('div')
      node.dataset.unreadAnchor = 'u1'
      root.append(node)
      // The row's arrival renders before any later timer runs, as it does in the browser.
      await act(async () => { await Promise.resolve() })
      await act(async () => { await vi.advanceTimersByTimeAsync(600) })
      expect(shown).not.toContain(true)
      expect(result.current.visible).toBe(false)
      // It was in view from the start, so no "new messages" line is owed.
      expect(result.current.marked).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a pending wait from the old chat out of the new one', async () => {
    // A list in a box of its own, as on a computer.
    window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const root = document.createElement('div')
      root.setAttribute('data-thread-viewport', '')
      document.body.append(root)
      const first = document.createElement('div')
      first.dataset.unreadAnchor = 'a'
      root.append(first)
      // While the new chat's list is still moving, its position is not settled.
      let moving = false
      let top = 0
      Object.defineProperty(root, 'scrollTop', { configurable: true, get: () => (moving ? (top += 5) : top), set: () => undefined })
      layout.anchor = IN_VIEW
      let shown: boolean[] = []
      const { result, rerender } = renderHook((id: string) => {
        const jump = useUnreadJump({ count: 1, anchorId: id, viewport: { current: root }, loadAnchor: async () => undefined })
        shown.push(jump.visible)
        return jump
      }, { initialProps: 'a' })
      await act(async () => { await vi.advanceTimersByTimeAsync(100) })
      moving = true
      first.remove()
      shown = []
      rerender('b')
      await act(async () => { await vi.advanceTimersByTimeAsync(400) })
      expect(shown).not.toContain(true)
      moving = false
      const next = document.createElement('div')
      next.dataset.unreadAnchor = 'b'
      root.append(next)
      await act(async () => { await vi.advanceTimersByTimeAsync(800) })
      expect(shown).not.toContain(true)
      expect(result.current.visible).toBe(false)
      expect(result.current.marked).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('still shows for an unloaded anchor while the list keeps changing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const root = document.createElement('div')
      root.setAttribute('data-thread-viewport', '')
      document.body.append(root)
      const { result } = renderHook(() => useUnreadJump({ count: 1, anchorId: 'u1', viewport: { current: root }, loadAnchor: async () => undefined }))
      // A streaming reply adds a node every 40ms, well inside the wait.
      for (let step = 0; step < 15; step += 1) {
        root.append(document.createElement('div'))
        await act(async () => { await vi.advanceTimersByTimeAsync(40) })
      }
      expect(result.current.visible).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not count text under a floating bar as on screen', async () => {
    const root = list()
    // The bar keeps its height in --top and the list inherits it; jsdom does not inherit.
    root.style.setProperty('--top', '100px')
    // Whole item behind the 100px bar.
    layout.anchor = [50, 100]
    const hidden = renderHook(() => useUnreadJump({ count: 1, anchorId: 'u1', viewport: { current: root }, loadAnchor: async () => undefined }))
    await waitFor(() => expect(hidden.result.current.visible).toBe(true))
    hidden.unmount()

    // Half of it peeks out below the bar: the reader can read it, no pill.
    layout.anchor = [60, 140]
    const peeking = renderHook(() => useUnreadJump({ count: 1, anchorId: 'u1', viewport: { current: root }, loadAnchor: async () => undefined }))
    await settle()
    expect(peeking.result.current.visible).toBe(false)
  })

  it('stays hidden when the whole list is already below the bar', async () => {
    const root = list()
    root.style.setProperty('--top', '100px')
    layout.anchor = [110, 150]
    const { result } = renderHook(() => useUnreadJump({ count: 1, anchorId: 'u1', viewport: { current: root }, loadAnchor: async () => undefined }))
    await settle()
    expect(result.current.visible).toBe(false)
  })
})
