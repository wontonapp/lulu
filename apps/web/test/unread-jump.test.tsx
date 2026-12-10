// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { useEffect } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DmView, GroupMessageView, GroupView } from '@cellar/shared'

import type { Round } from '../src/features/agents/model'
import { Conversation } from '../src/features/agents/conversation'
import { useUnreadJump } from '../src/features/chat/unread-jump'
import { setCacheOwner } from '../src/lib/query-cache'

const water = vi.hoisted(() => ({ on: false }))
vi.mock('../src/features/chat/read-water/settings', () => ({ useWaterEnabled: () => water.on }))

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

/** A computer, where a list scrolls in a box of its own. */
const computer = (): void => {
  window.matchMedia = ((query: string) => ({ ...matchMedia(query), matches: false })) as unknown as typeof window.matchMedia
}

beforeEach(() => {
  setCacheOwner('u1', true)
  window.matchMedia = matchMedia as unknown as typeof window.matchMedia
  Element.prototype.scrollTo = () => undefined
  // Stubbed as a pair: a frame the hook cancels on unmount must really stop, or it fires
  // after the environment is torn down and the whole run fails on an unhandled error.
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => setTimeout(() => run(0), 0) as unknown as number)
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  Element.prototype.getBoundingClientRect = function unreadGeometry(this: Element) {
    const el = this as HTMLElement
    const box = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 390, width: 390, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect
    if (el.dataset.unreadAnchor) return box(-40, 0)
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
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(json({}))))
})

afterEach(() => {
  water.on = false
  cleanup()
  vi.unstubAllGlobals()
})

const round = (id: string, seq: number): Round => ({
  id,
  seq,
  at: `2026-12-06T00:00:0${seq}.000Z`,
  user: { id: `u-${seq}`, text: `第 ${seq} 句`, attachments: [], reactions: [] },
  process: null,
  status: 'done',
  bubbles: [{ kind: 'text', text: `回答 ${seq}` }],
  tasks: [],
})

function view(rounds: Round[], firstUnreadRoundId: string | null, unread: number, onSeen: (seq: number) => void = () => undefined, taskId?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Conversation
          name="噜噜"
          taskId={taskId}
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
          onSeen={onSeen}
        />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

function conversation(rounds: Round[], firstUnreadRoundId: string | null, unread: number) {
  return render(view(rounds, firstUnreadRoundId, unread))
}

const divider = () => document.querySelector('[data-unread-divider]')
const capsule = () => document.querySelector('[data-unread-capsule]')

function observeVisible(visible: boolean): void {
  Element.prototype.getBoundingClientRect = function unreadGeometry(this: Element) {
    const el = this as HTMLElement
    const box = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 390, width: 390, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect
    if (el.dataset.unreadAnchor) return visible ? box(100, 140) : box(-40, 0)
    if (el.dataset.conversation || el.hasAttribute('data-thread-viewport') || el.dataset.dmThread || el.dataset.groupThread) return box(0, 800)
    return box(0, 40)
  }
  globalThis.IntersectionObserver = class {
    root = null
    rootMargin = ''
    thresholds = []
    constructor(readonly callback: IntersectionObserverCallback) {}
    observe(target: Element): void {
      if (!(target as HTMLElement).dataset.unreadAnchor) return
      queueMicrotask(() => this.callback([{ target, isIntersecting: visible } as IntersectionObserverEntry], this as unknown as IntersectionObserver))
    }
    unobserve(): void {}
    disconnect(): void {}
    takeRecords(): [] { return [] }
  } as unknown as typeof IntersectionObserver
}

describe('main conversation unread jump', () => {
  it('keeps the pill away for a reply that lands in view', async () => {
    observeVisible(true)
    const rounds = [1, 2, 3].map((seq) => round(`r${seq}`, seq))
    const { rerender } = render(view(rounds, null, 0))
    rerender(view([...rounds, round('r4', 4)], 'r4', 1))
    await waitFor(() => expect(capsule()).toBeNull())
  })

  it('brings the pill back for a reply that lands while the reader is away', async () => {
    observeVisible(false)
    const rounds = [1, 2, 3].map((seq) => round(`r${seq}`, seq))
    const { rerender } = render(view(rounds, null, 0))
    rerender(view([...rounds, round('r4', 4)], 'r4', 1))
    await waitFor(() => expect(capsule()).not.toBeNull())
  })

  it('leaves confirmation to visibility while the tab is hidden and the anchor is off screen', async () => {
    observeVisible(false)
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    try {
      const seen = vi.fn()
      const rounds = [1, 2, 3].map((seq) => round(`r${seq}`, seq))
      const { rerender } = render(view(rounds, null, 0, seen))
      rerender(view([...rounds, round('r4', 4)], 'r4', 1, seen))
      await new Promise((done) => setTimeout(done, 500))
      expect(seen).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    }
  })

  it('uses the new visit anchor after switching chats', async () => {
    observeVisible(false)
    const rounds = [1, 2, 3].map((seq) => round(`r${seq}`, seq))
    const first = render(view(rounds, 'r2', 2, () => undefined, 'chat-a'))
    await waitFor(() => expect(capsule()).not.toBeNull())
    first.rerender(view([...rounds, round('r4', 4)], 'r4', 1, () => undefined, 'chat-b'))
    await waitFor(() => expect(capsule()).not.toBeNull())
  })

  it('shows the number and marks the first unread round', async () => {
    computer()
    const rounds = [1, 2, 3, 4, 5].map((seq) => round(`r${seq}`, seq))
    conversation(rounds, 'r4', 2)
    const root = document.querySelector<HTMLElement>('[data-conversation]')!
    root.scrollTop = 200
    const button = (await waitFor(() => {
      const found = document.querySelector<HTMLButtonElement>('[data-unread-capsule]')
      expect(found).not.toBeNull()
      return found!
    })) as HTMLButtonElement
    expect(button.textContent).toContain('2')
    expect(divider()).toBeNull()

    fireEvent.click(button)
    await waitFor(() => expect(divider()).toBeTruthy())
    const anchor = document.querySelector('[data-unread-anchor="r4"]')
    expect(anchor).toBeTruthy()
    expect(divider()!.compareDocumentPosition(anchor!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(divider()))
    expect(root.scrollTop).toBeLessThan(200)
  })

  it('lands a deep jump below the crown instead of past the whole screen', async () => {
    computer()
    const outer = document.createElement('div')
    const crown = document.createElement('div')
    crown.className = 'chat-crown'
    const header = document.createElement('header')
    header.append(crown)
    const flex = document.createElement('div')
    const rel = document.createElement('div')
    const root = document.createElement('div')
    root.dataset.conversation = ''
    const anchor = document.createElement('div')
    anchor.dataset.unreadAnchor = 'u1'
    root.append(anchor)
    rel.append(root)
    flex.append(rel)
    outer.append(header, flex)
    document.body.append(outer)
    root.scrollTop = 1_000
    const original = Element.prototype.getBoundingClientRect
    Element.prototype.getBoundingClientRect = function geometry(this: Element) {
      const el = this as HTMLElement
      const scroll = root.scrollTop
      const box = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 390, width: 390, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect
      if (el.dataset.unreadAnchor) return box(740 - scroll, 780 - scroll)
      if (el.hasAttribute('data-unread-divider')) return box(700 - scroll, 716 - scroll)
      if (el === crown) return box(40, 120)
      if (el === root) return box(0, 800)
      return box(0, 40)
    }
    try {
      const viewport = { current: root }
      let reveal = (): void => undefined
      function Probe() {
        const jump = useUnreadJump({ count: 1, anchorId: 'u1', viewport, loadAnchor: async () => undefined })
        reveal = jump.reveal
        useEffect(() => {
          if (!jump.marked) return
          const line = document.createElement('div')
          line.dataset.unreadDivider = ''
          root.append(line)
          return () => line.remove()
        }, [jump.marked])
        return null
      }
      render(<Probe />)
      await act(async () => { reveal() })
      const line = await waitFor(() => {
        const found = document.querySelector('[data-unread-divider]')
        expect(found).not.toBeNull()
        return found!
      })
      await waitFor(() => expect(root.scrollTop).toBe(568))
      expect(line.getBoundingClientRect().top).toBeGreaterThanOrEqual(120)
      expect(line.getBoundingClientRect().bottom).toBeLessThan(800)
    } finally {
      Element.prototype.getBoundingClientRect = original
      outer.remove()
    }
  })

  it('lands a jump below a top bar floating over the list', async () => {
    computer()
    const page = document.createElement('div')
    const root = document.createElement('div')
    root.dataset.dmThread = ''
    // The bar keeps its height in --top on the page and the list inherits it;
    // jsdom does not inherit custom properties, so the list carries it here.
    root.style.setProperty('--top', '140px')
    const anchor = document.createElement('div')
    anchor.dataset.unreadAnchor = 'u1'
    root.append(anchor)
    page.append(root)
    document.body.append(page)
    root.scrollTop = 1_000
    const original = Element.prototype.getBoundingClientRect
    Element.prototype.getBoundingClientRect = function geometry(this: Element) {
      const el = this as HTMLElement
      const scroll = root.scrollTop
      const box = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 390, width: 390, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect
      if (el.dataset.unreadAnchor) return box(740 - scroll, 780 - scroll)
      if (el.hasAttribute('data-unread-divider')) return box(700 - scroll, 716 - scroll)
      if (el === root) return box(0, 800)
      return box(0, 40)
    }
    try {
      const viewport = { current: root }
      let reveal = (): void => undefined
      function Probe() {
        const jump = useUnreadJump({ count: 1, anchorId: 'u1', viewport, loadAnchor: async () => undefined })
        reveal = jump.reveal
        useEffect(() => {
          if (!jump.marked) return
          const line = document.createElement('div')
          line.dataset.unreadDivider = ''
          root.append(line)
          return () => line.remove()
        }, [jump.marked])
        return null
      }
      render(<Probe />)
      await act(async () => { reveal() })
      const line = await waitFor(() => {
        const found = document.querySelector('[data-unread-divider]')
        expect(found).not.toBeNull()
        return found!
      })
      await waitFor(() => expect(root.scrollTop).toBeLessThan(1_000))
      expect(line.getBoundingClientRect().top).toBeGreaterThanOrEqual(140)
      expect(line.getBoundingClientRect().bottom).toBeLessThan(800)
    } finally {
      Element.prototype.getBoundingClientRect = original
      page.remove()
    }
  })

  it('does not show the pill over an anchor already on screen', () => {
    const rect = Element.prototype.getBoundingClientRect
    Element.prototype.getBoundingClientRect = () => ({ top: 100, bottom: 140, left: 0, right: 390, width: 390, height: 40, x: 0, y: 100, toJSON: () => ({}) }) as DOMRect
    try {
      const rounds = [1, 2, 3, 4].map((seq) => round(`r${seq}`, seq))
      conversation(rounds, 'r4', 2)
      expect(capsule()).toBeNull()
    } finally {
      Element.prototype.getBoundingClientRect = rect
    }
  })
})

const groupMessage = (id: string, seq: number, text: string, mine = false, mentions: GroupMessageView['mentions'] = []): GroupMessageView => ({
  id,
  seq,
  role: 'user',
  text,
  attachments: [],
  reactions: [],
  createdAt: new Date(2026, 11, 6, 0, 0, seq).toISOString(),
  mine,
  agent: false,
  sender: { userId: mine ? 'me' : 'bob', name: mine ? '我' : '小明', agentName: null, image: null },
  mentions,
})

const groupView = (messages: GroupMessageView[], firstUnreadId: string | null, firstUnreadSeq: number | null, unread: number): GroupView => ({
  id: 'g1',
  taskId: 't1',
  name: '周五午饭',
  ownerId: 'bob',
  owner: false,
  joined: true,
  muted: false,
  trusted: false, statusNotes: [],
  members: [
    { userId: 'me', name: '我', username: 'me', joined: true, agentName: '我的噜噜', code: 'user:me', agentCode: 'lulu:me', image: null, owner: false, me: true },
    { userId: 'bob', name: '小明', username: 'bob', joined: true, agentName: '小明的噜噜', code: 'user:bob', agentCode: 'lulu:bob', image: null, owner: true, me: false },
  ],
  myLimit: null,
  avgPoints: 1,
  tiers: [5],
  typing: [],
  readSeq: 3,
  unread,
  firstUnreadId,
  firstUnreadSeq,
  messages,
})

function mountGroup(page: { group: GroupView; older?: GroupMessageView[]; fail?: boolean; delay?: number }) {
  const calls: string[] = []
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    const url = String(input)
    calls.push(url)
    if (url.includes('/messages')) {
      if (page.fail) return Promise.resolve(new Response('nope', { status: 500 }))
      return page.delay ? new Promise((resolve) => setTimeout(() => resolve(json({ messages: page.older ?? [] })), page.delay)) : Promise.resolve(json({ messages: page.older ?? [] }))
    }
    if (url.includes('/api/groups/g1')) return Promise.resolve(json({ group: page.group }))
    if (url.includes('/api/auth/me')) return Promise.resolve(json({ user: { id: 'me', username: 'me', role: 'member' } }))
    return Promise.resolve(json({}))
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/group/g1']}>
        <Routes>
          <Route path="/group/:groupId" element={<GroupPageLazy />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return calls
}

import { GroupPage } from '../src/features/groups/group-page'
import { DmPage } from '../src/features/friends/dm-page'

function GroupPageLazy() {
  return <GroupPage />
}

describe('capsule before the anchor resolves', () => {
  function rootWith(id: string | null, withNode = true): { root: HTMLElement; viewport: { current: HTMLElement }; setAnchor: (next: string | null) => void; place: (top: number, bottom: number) => void; intersects: (yes: boolean) => void } {
    const root = document.createElement('div')
    if (id && withNode) {
      const node = document.createElement('div')
      node.dataset.unreadAnchor = id
      root.append(node)
    }
    let top = -40
    let bottom = 0
    Element.prototype.getBoundingClientRect = function box(this: Element) {
      const values = this === root ? { top: 0, bottom: 800 } : { top, bottom }
      return { ...values, left: 0, right: 390, width: 390, height: values.bottom - values.top, x: 0, y: values.top, toJSON: () => ({}) } as DOMRect
    }
    const callbacks: IntersectionObserverCallback[] = []
  globalThis.IntersectionObserver = class {
      constructor(cb: IntersectionObserverCallback) { callbacks.push(cb) }
      root = null
      rootMargin = ''
      thresholds = []
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
      takeRecords(): [] { return [] }
    } as unknown as typeof IntersectionObserver
    return {
      root,
      viewport: { current: root },
      setAnchor: (next) => {
        root.replaceChildren()
        if (next) {
          const node = document.createElement('div')
          node.dataset.unreadAnchor = next
          root.append(node)
        }
      },
      place: (nextTop, nextBottom) => {
        top = nextTop
        bottom = nextBottom
      },
      intersects: (yes) => {
        const node = root.querySelector<HTMLElement>('[data-unread-anchor]')
        if (node) for (const cb of callbacks) cb([{ isIntersecting: yes, target: node } as unknown as IntersectionObserverEntry], {} as IntersectionObserver)
      },
    }
  }

  it('stays hidden while the anchor id is not known yet', async () => {
    const ctx = rootWith(null)
    const { result } = renderHook(() => useUnreadJump({ count: 2, anchorId: null, viewport: ctx.viewport, loadAnchor: async () => undefined }))
    expect(result.current.visible).toBe(false)
    await act(async () => { await result.current.reveal() })
    expect(result.current.error).toBe(false)
  })

  it('observes the anchor that arrives after mount', async () => {
    const ctx = rootWith(null)
    const { result, rerender } = renderHook((id: string | null) => useUnreadJump({ count: 1, anchorId: id, viewport: ctx.viewport, loadAnchor: async () => undefined }), { initialProps: null as string | null })
    ctx.setAnchor('u1')
    rerender('u1')
    ctx.intersects(true)
    await waitFor(() => expect(result.current.visible).toBe(false))
  })

  it('shows the next chat capsule after a switch', async () => {
    const ctx = rootWith('u1')
    const { result, rerender } = renderHook((id: string | null) => useUnreadJump({ count: 1, anchorId: id, viewport: ctx.viewport, loadAnchor: async () => undefined }), { initialProps: 'u1' as string | null })
    ctx.intersects(true)
    await waitFor(() => expect(result.current.visible).toBe(false))
    ctx.setAnchor('u2')
    rerender('u2')
    await waitFor(() => expect(result.current.visible).toBe(true))
  })

  it('keeps the entry count after a partial read', async () => {
    const ctx = rootWith('u1')
    const { result, rerender } = renderHook((count: number) => useUnreadJump({ count, anchorId: 'u1', viewport: ctx.viewport, loadAnchor: async () => undefined }), { initialProps: 4 })
    await waitFor(() => expect(result.current.visible).toBe(true))
    rerender(2)
    expect(result.current.count).toBe(4)
  })

  it('has no pill for an anchor below the viewport', async () => {
    const ctx = rootWith('u1')
    ctx.place(900, 940)
    const { result } = renderHook(() => useUnreadJump({ count: 1, anchorId: 'u1', viewport: ctx.viewport, loadAnchor: async () => undefined }))
    await waitFor(() => expect(result.current.visible).toBe(false))
  })

  it('spends the pill after a jump and does not bring it back', async () => {
    const ctx = rootWith('u1')
    const { result } = renderHook(() => useUnreadJump({ count: 1, anchorId: 'u1', viewport: ctx.viewport, loadAnchor: async () => undefined }))
    await waitFor(() => expect(result.current.visible).toBe(true))
    act(() => result.current.reveal())
    await waitFor(() => expect(result.current.marked).toBe(true))
    expect(result.current.visible).toBe(false)
    ctx.place(-40, 0)
    ctx.intersects(false)
    await waitFor(() => expect(result.current.visible).toBe(false))
  })

  it('does not re-render or rebuild its observer while text streams elsewhere in the list', async () => {
    const ctx = rootWith('u1')
    let built = 0
    const Base = globalThis.IntersectionObserver
    globalThis.IntersectionObserver = class extends Base {
      constructor(cb: IntersectionObserverCallback, init?: IntersectionObserverInit) {
        super(cb, init)
        built += 1
      }
    } as unknown as typeof IntersectionObserver
    let renders = 0
    const { result } = renderHook(() => {
      renders += 1
      return useUnreadJump({ count: 1, anchorId: 'u1', viewport: ctx.viewport, loadAnchor: async () => undefined })
    })
    await waitFor(() => expect(result.current.visible).toBe(true))
    const [builtBefore, rendersBefore] = [built, renders]
    for (let i = 0; i < 5; i += 1) {
      ctx.root.append(document.createElement('p'))
      await act(() => Promise.resolve())
    }
    expect(built).toBe(builtBefore)
    expect(renders).toBe(rendersBefore)
  })

  it('stops watching the list once the unread has been reached', async () => {
    const ctx = rootWith('u1')
    let renders = 0
    const { result } = renderHook(() => {
      renders += 1
      return useUnreadJump({ count: 1, anchorId: 'u1', viewport: ctx.viewport, loadAnchor: async () => undefined })
    })
    await waitFor(() => expect(result.current.visible).toBe(true))
    act(() => result.current.reveal())
    await waitFor(() => expect(result.current.marked).toBe(true))
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    const before = renders
    for (let i = 0; i < 5; i += 1) {
      const node = document.createElement('div')
      node.dataset.unreadAnchor = 'u1'
      ctx.root.replaceChildren(node)
      await act(() => Promise.resolve())
    }
    expect(renders).toBe(before)
  })

  it('notices an anchor attribute added in place to a row that is already on the page', async () => {
    // A side chat folds several messages of one turn into one row; the unread id can reach that row later.
    const ctx = rootWith(null)
    const row = document.createElement('div')
    ctx.root.append(row)
    const { result, rerender } = renderHook((props: { anchorId: string | null }) => useUnreadJump({ count: 1, anchorId: props.anchorId, viewport: ctx.viewport, loadAnchor: async () => undefined }), { initialProps: { anchorId: null as string | null } })
    rerender({ anchorId: 'u1' })
    await waitFor(() => expect(result.current.visible).toBe(true))
    ctx.place(100, 140)
    act(() => {
      row.dataset.unreadAnchor = 'u1'
      row.append(document.createElement('p'))
    })
    await waitFor(() => expect(result.current.visible).toBe(false))
    expect(result.current.marked).toBe(true)
  })

  it('stops watching once the pill is spent by the count clearing first, and watches again for the next anchor', async () => {
    const ctx = rootWith('u1')
    let renders = 0
    const { result, rerender } = renderHook((props: { anchorId: string; count: number }) => {
      renders += 1
      return useUnreadJump({ count: props.count, anchorId: props.anchorId, viewport: ctx.viewport, loadAnchor: async () => undefined })
    }, { initialProps: { anchorId: 'u1', count: 1 } })
    await waitFor(() => expect(result.current.visible).toBe(true))
    rerender({ anchorId: 'u1', count: 0 })
    await act(() => Promise.resolve())
    ctx.place(100, 140)
    ctx.intersects(true)
    await act(() => Promise.resolve())
    const before = renders
    for (let i = 0; i < 4; i += 1) {
      ctx.setAnchor('u1')
      await act(() => Promise.resolve())
    }
    expect(renders).toBe(before)
    // A new anchor is watched again.
    ctx.place(-40, 0)
    rerender({ anchorId: 'u2', count: 1 })
    ctx.setAnchor('u2')
    await waitFor(() => expect(result.current.visible).toBe(true))
  })

  it('stays spent when an anchor first seen in view leaves upward', async () => {
    const ctx = rootWith('u1')
    ctx.place(100, 140)
    const { result } = renderHook(() => useUnreadJump({ count: 1, anchorId: 'u1', viewport: ctx.viewport, loadAnchor: async () => undefined }))
    await waitFor(() => expect(result.current.visible).toBe(false))
    ctx.place(-40, 0)
    ctx.root.append(document.createElement('span'))
    ctx.intersects(false)
    await waitFor(() => expect(result.current.visible).toBe(false))
    expect(result.current.marked).toBe(false)
  })

  it('marks the divider when an unloaded anchor is scrolled into view', async () => {
    const ctx = rootWith('u1', false)
    const { result, rerender } = renderHook(() => useUnreadJump({ count: 1, anchorId: 'u1', viewport: ctx.viewport, loadAnchor: async () => undefined }))
    await waitFor(() => expect(result.current.visible).toBe(true))
    await new Promise((done) => setTimeout(done, 80))
    ctx.place(100, 140)
    ctx.setAnchor('u1')
    rerender()
    ctx.intersects(true)
    await waitFor(() => expect(result.current.marked).toBe(true))
    expect(result.current.visible).toBe(false)
  })

  it('does not mark when the first page returns after settling with the anchor in view', async () => {
    const ctx = rootWith(null)
    const { result, rerender } = renderHook((id: string | null) => useUnreadJump({ count: 1, anchorId: id, viewport: ctx.viewport, loadAnchor: async () => undefined }), { initialProps: null as string | null })
    await new Promise((done) => setTimeout(done, 80))
    ctx.place(100, 140)
    ctx.setAnchor('u1')
    rerender('u1')
    await new Promise((done) => setTimeout(done, 80))
    await waitFor(() => expect(result.current.visible).toBe(false))
    expect(result.current.marked).toBe(false)
  })

  it('does not mark after switching to a chat whose unread is in view', async () => {
    const ctx = rootWith('u1')
    ctx.place(-40, 0)
    const { result, rerender } = renderHook((id: string) => useUnreadJump({ count: 1, anchorId: id, viewport: ctx.viewport, loadAnchor: async () => undefined }), { initialProps: 'u1' })
    await waitFor(() => expect(result.current.visible).toBe(true))
    ctx.place(100, 140)
    ctx.setAnchor('u2')
    rerender('u2')
    await new Promise((done) => setTimeout(done, 80))
    await waitFor(() => expect(result.current.visible).toBe(false))
    expect(result.current.marked).toBe(false)
  })

  it('marks the divider when the reader scrolls up to the anchor', async () => {
    const ctx = rootWith('u1')
    const { result } = renderHook(() => useUnreadJump({ count: 1, anchorId: 'u1', viewport: ctx.viewport, loadAnchor: async () => undefined }))
    await waitFor(() => expect(result.current.visible).toBe(true))
    ctx.place(100, 140)
    ctx.intersects(true)
    await waitFor(() => expect(result.current.marked).toBe(true))
    expect(result.current.visible).toBe(false)
  })
})

describe('group unread jump', () => {
  it('marks the first unread message', async () => {
    const messages = [groupMessage('m4', 4, '四'), groupMessage('m5', 5, '五', true), groupMessage('m6', 6, '六')]
    mountGroup({ group: groupView(messages, 'm4', 4, 2) })
    const button = await screen.findByRole('button', { name: '跳到 2 条未读' })
    fireEvent.click(button)
    // Divider and marker come from one render; wait for both under load.
    await waitFor(() => {
      expect(divider()).toBeTruthy()
      expect(document.querySelector('[data-unread-anchor="m4"]')).toBeTruthy()
    }, { timeout: 5_000 })
    const anchor = document.querySelector('[data-unread-anchor="m4"]')
    expect(divider()!.compareDocumentPosition(anchor!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('shows a mention capsule before the unread one and jumps to it', async () => {
    computer()
    const original = Element.prototype.getBoundingClientRect
    let scroll = 1_000
    Element.prototype.getBoundingClientRect = function mentionGeometry(this: Element) {
      const el = this as HTMLElement
      const box = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 390, width: 390, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect
      if (el.dataset.mentionAnchor) return box(740 - scroll, 780 - scroll)
      if (el.hasAttribute('data-mention-line')) return box(700 - scroll, 716 - scroll)
      if (el.dataset.groupThread) return box(0, 800)
      return box(0, 40)
    }
    try {
    const messages = [groupMessage('m4', 4, '四 @你', false, [{ token: 'user:me', name: '我', agent: false, gone: false }]), groupMessage('m5', 5, '五', true)]
    mountGroup({ group: groupView(messages, 'm4', 4, 1) })
    const mention = await waitFor(() => {
      const found = document.querySelector<HTMLButtonElement>('[data-mention-capsule]')
      expect(found).not.toBeNull()
      return found!
    })
    const root = document.querySelector<HTMLElement>('[data-group-thread]')!
    Object.defineProperty(root, 'scrollTop', { configurable: true, get: () => scroll, set: (value: number) => { scroll = value } })
    root.scrollTop = 1_000
    expect(document.querySelector('[data-unread-capsule]')).toBeNull()
    fireEvent.click(mention)
    await waitFor(() => expect(document.querySelector('[data-mention-line]')).not.toBeNull())
    await waitFor(() => expect(scroll).toBe(688))
    expect(document.querySelector('[data-mention-capsule]')).toBeNull()
    root.append(document.createElement('span'))
    await new Promise((done) => setTimeout(done, 40))
    expect(document.querySelector('[data-mention-capsule]')).toBeNull()
    } finally {
      Element.prototype.getBoundingClientRect = original
    }
  })

  it('keeps the mention until a slow page lands, then advances to the next mention', async () => {
    const original = Element.prototype.getBoundingClientRect
    Element.prototype.getBoundingClientRect = function geometry(this: Element) {
      const el = this as HTMLElement
      const box = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 390, width: 390, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect
      if (el.dataset.mentionAnchor) return box(-140, -100)
      if (el.dataset.groupThread) return box(0, 800)
      return box(0, 40)
    }
    try {
      const messages = [groupMessage('m6', 6, '六', true), groupMessage('m7', 7, '七', true)]
      const older = [groupMessage('m4', 4, '四 @你', false, [{ token: 'user:me', name: '我', agent: false, gone: false }]), groupMessage('m5', 5, '五 @你', false, [{ token: 'user:me', name: '我', agent: false, gone: false }])]
      mountGroup({ group: groupView(messages, 'm4', 4, 2), older, delay: 500 })
      const capsule = await waitFor(() => {
        const found = document.querySelector<HTMLButtonElement>('[data-mention-capsule]')
        expect(found).not.toBeNull()
        return found!
      })
      fireEvent.click(capsule)
      await new Promise((done) => setTimeout(done, 450))
      expect(document.querySelector('[data-mention-capsule]')).not.toBeNull()
      await waitFor(() => expect(document.querySelector('[data-mention-line="m4"]')).not.toBeNull(), { timeout: 2_000 })
      expect(document.querySelector('[data-mention-capsule]')).not.toBeNull()
      fireEvent.click(document.querySelector('[data-mention-capsule]')!)
      await waitFor(() => expect(document.querySelector('[data-mention-line="m5"]')).not.toBeNull(), { timeout: 2_000 })
      expect(document.querySelector('[data-mention-capsule]')).toBeNull()
    } finally {
      Element.prototype.getBoundingClientRect = original
    }
  })

  it('ignores another lulu mention and a read historical mention', async () => {
    const messages = [groupMessage('m4', 4, '四 @别人', false, [{ token: 'lulu:other', name: '别人', agent: true, gone: false }]), groupMessage('m5', 5, '五', true)]
    mountGroup({ group: groupView(messages, 'm4', 4, 1) })
    await waitFor(() => expect(document.querySelector('[data-unread-capsule]')).not.toBeNull())
    expect(document.querySelector('[data-mention-capsule]')).toBeNull()
  })

  it('treats a mention of my own lulu as mine', async () => {
    const original = Element.prototype.getBoundingClientRect
    Element.prototype.getBoundingClientRect = function geometry(this: Element) {
      const el = this as HTMLElement
      const box = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 390, width: 390, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect
      if (el.dataset.mentionAnchor) return box(-40, 0)
      if (el.dataset.groupThread) return box(0, 800)
      return box(0, 40)
    }
    try {
      const messages = [groupMessage('m4', 4, '四 @你的噜噜', false, [{ token: 'lulu:me', name: '我的噜噜', agent: true, gone: false }])]
      mountGroup({ group: groupView(messages, 'm4', 4, 1) })
      await waitFor(() => expect(document.querySelector('[data-mention-capsule]')).not.toBeNull())
    } finally {
      Element.prototype.getBoundingClientRect = original
    }
  })

  it('does not show a mention that is already read', async () => {
    const original = Element.prototype.getBoundingClientRect
    Element.prototype.getBoundingClientRect = function geometry(this: Element) {
      const el = this as HTMLElement
      const box = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 390, width: 390, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect
      if (el.dataset.mentionAnchor) return box(-40, 0)
      if (el.dataset.groupThread) return box(0, 800)
      return box(0, 40)
    }
    try {
      const messages = [groupMessage('m4', 4, '四 @你', false, [{ token: 'user:me', name: '我', agent: false, gone: false }]), groupMessage('m5', 5, '五', true)]
      mountGroup({ group: groupView(messages, null, null, 0) })
      await screen.findByText('五')
      await new Promise((done) => setTimeout(done, 80))
      expect(document.querySelector('[data-mention-capsule]')).toBeNull()
    } finally {
      Element.prototype.getBoundingClientRect = original
    }
  })

  it('asks for the page around the first unread instead of paging from the oldest', async () => {
    const messages = [groupMessage('m6', 6, '六'), groupMessage('m7', 7, '七')]
    const calls = mountGroup({ group: groupView(messages, 'm3', 3, 4), older: [groupMessage('m3', 3, '三'), groupMessage('m4', 4, '四'), groupMessage('m5', 5, '五')] })
    fireEvent.click(await screen.findByRole('button', { name: '跳到 4 条未读' }))
    await waitFor(() => {
      expect(divider()).toBeTruthy()
      expect(document.querySelector('[data-unread-anchor="m3"]')).toBeTruthy()
    }, { timeout: 5_000 })
    expect(calls.some((url) => url.includes('/api/groups/g1/messages?before=4'))).toBe(true)
  })

  it('shows a retry when the page fails, then jumps on retry', async () => {
    const messages = [groupMessage('m6', 6, '六')]
    const page = { group: groupView(messages, 'm3', 3, 4), older: [groupMessage('m3', 3, '三')], fail: true }
    mountGroup(page)
    fireEvent.click(await screen.findByRole('button', { name: '跳到 4 条未读' }))
    // Four automatic tries run out before the manual retry appears.
    const status = await screen.findByRole('status', {}, { timeout: 10000 })
    expect(status.textContent).toContain('未读没加载出来')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '重试' })))
    page.fail = false
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(divider()).toBeTruthy())
  })
})

describe('unread marker', () => {
  it('stays after the count clears and focuses the divider', async () => {
    const host = document.createElement('div')
    const item = document.createElement('div')
    item.dataset.unreadAnchor = 'r2'
    const line = document.createElement('div')
    line.dataset.unreadDivider = ''
    line.tabIndex = -1
    host.append(item, line)
    document.body.append(host)
    const viewport = { current: host }
    const { result, rerender } = renderHook(
      (props: { count: number; anchorId: string | null }) => useUnreadJump({ count: props.count, anchorId: props.anchorId, viewport, loadAnchor: async () => undefined }),
      { initialProps: { count: 1, anchorId: 'r2' } as { count: number; anchorId: string | null } },
    )
    await result.current.reveal()
    await waitFor(() => expect(result.current.marked).toBe(true))
    await waitFor(() => expect(document.activeElement).toBe(line))
    rerender({ count: 0, anchorId: 'r2' })
    expect(result.current.marked).toBe(true)
  })
})

describe('dm unread jump', () => {
  it('shows the number and targets the first peer line', async () => {
    const messages = [
      { id: 'd4', seq: 4, role: 'user' as const, text: '在吗', attachments: [], reactions: [], createdAt: new Date().toISOString(), mine: false, agent: false, agentName: null },
      { id: 'd5', seq: 5, role: 'user' as const, text: '我在', attachments: [], reactions: [], createdAt: new Date().toISOString(), mine: true, agent: false, agentName: null },
    ]
    const dm: DmView = {
      id: 'd1',
      taskId: 't1',
      peer: { userId: 'u2', name: '同事', username: 'mate', image: null, humanButton: 'all' },
      takeoverUntil: 0,
      humanAsked: false,
      peerTakeover: false,
      peerTakeoverUntil: 0,
      introSeen: true,
      typing: false,
      typingName: null,
      mayAskHuman: false,
      trusted: false, statusNotes: [],
      readSeq: 3,
      unread: 1,
      firstUnreadId: 'd4',
      firstUnreadSeq: 4,
      messages,
    }
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/dms/t1') && !url.includes('/messages')) return Promise.resolve(json({ dm }))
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
    fireEvent.click(await screen.findByRole('button', { name: '跳到 1 条未读' }))
    await waitFor(() => expect(divider()).toBeTruthy())
    expect(document.querySelector('[data-unread-anchor="d4"]')).toBeTruthy()
  })

  it('reports a seen seq when the unread water is on', async () => {
    water.on = true
    globalThis.IntersectionObserver = class {
      constructor(readonly callback: IntersectionObserverCallback) {}
      observe(target: Element): void {
        if ((target as HTMLElement).hasAttribute('data-tint-key')) queueMicrotask(() => this.callback([{ target, isIntersecting: true, intersectionRect: { height: 40 } } as unknown as IntersectionObserverEntry], this as unknown as IntersectionObserver))
      }
      unobserve(): void {}
      disconnect(): void {}
    } as unknown as typeof IntersectionObserver
    const messages = [{ id: 'd4', seq: 4, role: 'user' as const, text: '在吗', attachments: [], reactions: [], createdAt: new Date().toISOString(), mine: false, agent: false, agentName: null }]
    const dm: DmView = { id: 'd1', taskId: 't1', peer: { userId: 'u2', name: '同事', username: 'mate', image: null, humanButton: 'all' }, takeoverUntil: 0, humanAsked: false, peerTakeover: false, peerTakeoverUntil: 0, introSeen: true, typing: false, typingName: null, mayAskHuman: false, trusted: false, statusNotes: [], readSeq: 3, unread: 1, firstUnreadId: 'd4', firstUnreadSeq: 4, messages }
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/api/tasks/t1/read') && init?.method === 'POST') return Promise.resolve(json({ readSeq: Number((JSON.parse(String(init.body)) as { seq?: number }).seq) }))
      if (url.includes('/api/dms/t1') && !url.includes('/messages')) return Promise.resolve(json({ dm }))
      return Promise.resolve(json({}))
    }))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/dm/t1']}>
          <Routes><Route path="/dm/:taskId" element={<DmPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await screen.findByText('在吗')
    await new Promise((done) => setTimeout(done, 200))
    const tint = await waitFor(() => {
      const node = document.querySelector<HTMLElement>('[data-read-tint]')
      expect(node).not.toBeNull()
      return node!
    })
    await new Promise((done) => setTimeout(done, 50))
    const ended = new Event('animationend', { bubbles: true })
    Object.defineProperty(ended, 'animationName', { value: 'read-tint-fade' })
    act(() => tint.dispatchEvent(ended))
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([input, init]) => String(input).endsWith('/api/tasks/t1/read') && init?.method === 'POST')).toBe(true), { timeout: 4_000 })
    const call = vi.mocked(fetch).mock.calls.find(([input, init]) => String(input).endsWith('/api/tasks/t1/read') && init?.method === 'POST')
    expect(JSON.parse(String(call![1]?.body))).toEqual({ seq: 4 })
  })
})
