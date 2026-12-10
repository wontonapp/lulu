// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useCallback, useRef, useState, type ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { Conversation } from '../src/features/agents/conversation'
import type { Round } from '../src/features/agents/model'
import { forgetPlaces, useKeepPlace } from '../src/features/chat/keep-place'
import { useSeenSeq } from '../src/features/chat/seen-seq'
import { TaskContext, type TaskContextValue } from '../src/features/chat/task-context'
import { Thread } from '../src/features/chat/thread'
import { useUnreadJump } from '../src/features/chat/unread-jump'
import { useBoxScrollFollow } from '../src/features/chat/use-scroll-follow'
import { useKeyboard, useScreen } from '../src/features/shell/screen'
import { useListScroll } from '../src/features/shell/scroller'
import { setCacheOwner } from '../src/lib/query-cache'
import { EMPTY_VIEW } from '../src/lib/task-view'

/**
 * A phone page that scrolls the document. jsdom lays nothing out, so the page
 * is this model: the rows stacked from the top of the document, the window's
 * height, and how far the document is scrolled.
 */
const page = { heights: {} as Record<string, number>, view: 400, top: 0, height: null as number | null, box: 0 }

const idOf = (row: Element): string | null => row.getAttribute('data-row') ?? row.getAttribute('data-seq') ?? row.getAttribute('data-row-id')
const rows = (): string[] => [...document.querySelectorAll('[data-row], [data-seq], [data-row-id]')].map((row) => idOf(row)!)
const full = (): number => page.height ?? rows().reduce((sum, row) => sum + (page.heights[row] ?? 0), 0)
const clamp = (value: number): number => Math.max(0, Math.min(value, full() - page.view))
/** The part of the screen that can be seen: the visual viewport where there is one. */
const seen = (): { top: number; height: number } => window.visualViewport ? { top: window.visualViewport.offsetTop, height: window.visualViewport.height } : { top: 0, height: page.view }
/**
 * While the keyboard is up a conversation holds the part of the screen that
 * can be seen and its list scrolls inside itself (styles.css); the document,
 * with nothing left in its flow, goes back to its top.
 */
const boxed = (): boolean => html.hasAttribute('data-typing') && document.querySelector('[data-keep-place]') !== null
const docTop = (): number => (boxed() ? (page.top = 0) : clamp(page.top))
const boxTop = (): number => (boxed() ? Math.max(0, Math.min(page.box, full() - seen().height)) : (page.box = 0))
const rect = (top: number, height: number): DOMRect => ({ top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) })
const html = document.documentElement

function phone(mobile: boolean, coarse = false): void {
  window.matchMedia = ((query: string) => ({ matches: (mobile && query.includes('max-width: 767px')) || (coarse && query.includes('coarse')), media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
}

const realRect = HTMLElement.prototype.getBoundingClientRect
beforeEach(() => {
  forgetPlaces()
  Object.assign(page, { heights: {}, view: 400, top: 0, height: null, box: 0 })
  phone(true)
  Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => page.view })
  Object.defineProperty(html, 'scrollHeight', { configurable: true, get: () => (boxed() ? page.view : full()) })
  Object.defineProperty(html, 'scrollTop', { configurable: true, get: docTop, set: (value: number) => { if (!boxed()) page.top = clamp(value) } })
  Object.defineProperty(window, 'scrollY', { configurable: true, get: docTop })
  window.scrollTo = ((options: ScrollToOptions | number, y?: number) => {
    if (!boxed()) page.top = clamp(typeof options === 'number' ? (y ?? 0) : (options.top ?? page.top))
  }) as typeof window.scrollTo
  Element.prototype.scrollTo = (() => undefined) as Element['scrollTo']
  // A side chat's list is marked only by the hook that keeps its place.
  const list = (node: HTMLElement): boolean => node.hasAttribute('data-list') || node.hasAttribute('data-keep-place')
  Object.defineProperty(HTMLElement.prototype, 'scrollTop', { configurable: true, get(this: HTMLElement) { return list(this) ? boxTop() : 0 }, set(this: HTMLElement, value: number) { if (list(this) && boxed()) page.box = Math.max(0, Math.min(value, full() - seen().height)) } })
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get(this: HTMLElement) { return list(this) && boxed() ? full() : 0 } })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get(this: HTMLElement) { return list(this) && boxed() ? seen().height : 0 } })
  const topOf = (id: string): number => rows().slice(0, rows().indexOf(id)).reduce((sum, row) => sum + (page.heights[row] ?? 0), 0) - (boxed() ? boxTop() - seen().top : docTop())
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const id = idOf(this)
    if (id !== null && id in page.heights) return rect(topOf(id), page.heights[id]!)
    // A line drawn above a row starts where that row does.
    if (this.matches('[data-mention-line], [data-unread-divider]')) {
      let next = this.nextElementSibling
      while (next && idOf(next) === null) next = next.nextElementSibling
      const below = next ? idOf(next) : null
      if (below !== null && below in page.heights) return rect(topOf(below), 0)
    }
    if (boxed() && list(this)) return rect(seen().top, seen().height)
    return rect(-docTop(), this.hasAttribute('data-list') ? full() : 0)
  }
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  })
  sessionStorage.clear()
  URL.createObjectURL ??= () => ''
  URL.revokeObjectURL ??= () => undefined
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  HTMLElement.prototype.getBoundingClientRect = realRect
  delete (html as unknown as Record<string, unknown>).scrollHeight
  delete (html as unknown as Record<string, unknown>).scrollTop
  delete (window as unknown as Record<string, unknown>).innerHeight
  delete (window as unknown as Record<string, unknown>).scrollY
  for (const key of ['scrollTop', 'scrollHeight', 'clientHeight']) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key]
})

const frame = (): Promise<void> => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
/** The reader drags the page to `to`. */
async function drag(to: number): Promise<void> {
  fireEvent.wheel(document.querySelector('[data-list]') ?? document.body)
  page.top = clamp(to)
  fireEvent.scroll(window)
  await frame()
}
const offsetOf = (row: string): number => document.querySelector(`[data-row="${row}"]`)!.getBoundingClientRect().top

function List({ rows: ids, tail, unread }: { rows: string[]; tail: string; unread?: string }) {
  const viewport = useRef<HTMLDivElement>(null)
  const place = useKeepPlace({ viewport, placeKey: 'chat-1', rowAttr: 'data-row', tail })
  const jump = useUnreadJump({ count: unread ? 2 : 0, anchorId: unread ?? null, viewport, loadAnchor: async () => undefined, onJump: place.stopFollowing })
  return (
    <>
      <div ref={viewport} data-list>
        <div>{ids.map((id) => <div key={id} data-row={id} data-unread-anchor={id === unread ? id : undefined} />)}</div>
      </div>
      <i data-new={place.hasNew ? '1' : '0'} data-capsule={jump.visible ? '1' : '0'} />
    </>
  )
}
const ROWS = ['a', 'b', 'c', 'd', 'e', 'f']
const even = (): void => { for (const row of [...ROWS, 'g', 'h', 'x', 'y']) page.heights[row] = 200 }
const flag = (name: 'new' | 'capsule'): boolean => document.querySelector(`[data-${name}]`)!.getAttribute(`data-${name}`) === '1'

describe('a conversation on a phone scrolls the document', () => {
  it('opens on the newest line by scrolling the window', () => {
    even()
    render(<List rows={ROWS} tail="f" />)
    expect(html.scrollTop).toBe(800)
  })

  it('stays on the newest line when the browser moves the page before the reader touches it', async () => {
    even()
    render(<List rows={ROWS} tail="f" />)
    page.top = 150
    fireEvent.scroll(window)
    await frame()
    expect(html.scrollTop).toBe(800)
    expect(flag('new')).toBe(false)
  })

  it('follows new lines at the bottom, and leaves a reader who scrolled up where they are with news below', async () => {
    even()
    const view = render(<List rows={ROWS} tail="f" />)
    view.rerender(<List rows={[...ROWS, 'g']} tail="g" />)
    expect(html.scrollTop).toBe(1000)
    expect(flag('new')).toBe(false)

    await drag(300)
    view.rerender(<List rows={[...ROWS, 'g', 'h']} tail="h" />)
    expect(html.scrollTop).toBe(300)
    expect(flag('new')).toBe(true)
  })

  it('keeps the line in view still when older lines come in above it', async () => {
    even()
    const view = render(<List rows={ROWS} tail="f" />)
    await drag(500)
    const before = offsetOf('c')
    view.rerender(<List rows={['x', 'y', ...ROWS]} tail="f" />)
    expect(offsetOf('c')).toBe(before)
    expect(html.scrollTop).toBe(900)
  })

  it('offers the jump to the first unread line while it is above the window', async () => {
    even()
    render(<List rows={ROWS} tail="f" unread="b" />)
    await frame()
    await frame()
    await waitFor(() => expect(flag('capsule')).toBe(true))
  })
})

/** Reports, for every row it watches, whether the row's box meets its root's (the window when none) less the margins. */
class Observer {
  static all = new Set<Observer>()
  readonly watched = new Set<Element>()
  constructor(readonly run: (entries: Array<{ target: Element; isIntersecting: boolean; intersectionRect: { height: number } }>) => void, readonly init: IntersectionObserverInit = {}) {
    Observer.all.add(this)
  }
  observe(node: Element): void { this.watched.add(node) }
  unobserve(node: Element): void { this.watched.delete(node) }
  disconnect(): void { Observer.all.delete(this) }
  look(): void {
    const [top = 0, , bottom = 0] = (this.init.rootMargin ?? '0px').split(' ').map((part) => parseFloat(part))
    const root = this.init.root instanceof Element ? this.init.root.getBoundingClientRect() : rect(0, window.innerHeight)
    this.run([...this.watched].map((target) => {
      const box = target.getBoundingClientRect()
      const meets = box.bottom > root.top - top && box.top < root.bottom + bottom
      return { target, isIntersecting: meets, intersectionRect: { height: meets ? 1 : 0 } }
    }))
  }
}

function Seen({ onSeen }: { onSeen: (seq: number) => void }) {
  const viewport = useRef<HTMLDivElement>(null)
  useSeenSeq(viewport, onSeen)
  return <div ref={viewport} data-list>{['1', '2', '3', '4', '5', '6'].map((seq) => <div key={seq} data-seq={seq} />)}</div>
}

it('on a phone counts as read only the lines inside the window', async () => {
  setCacheOwner('u1', true)
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  vi.stubGlobal('IntersectionObserver', Observer)
  for (const seq of ['1', '2', '3', '4', '5', '6']) page.heights[seq] = 200
  const seen = vi.fn()
  render(<Seen onSeen={seen} />)
  act(() => { for (const one of Observer.all) one.look() })
  await act(() => new Promise((resolve) => setTimeout(resolve, 400)))
  expect(seen).toHaveBeenLastCalledWith(2)
  setCacheOwner(null, true)
})

function Keys() {
  const keyboard = useKeyboard()
  return (
    <div data-screen="">
      <div className="h-dvh"><textarea aria-label="输入" /></div>
      <i data-keyboard={keyboard ? '1' : '0'} />
    </div>
  )
}

it('on a phone the keyboard coming and going leaves the page where the reader had it', async () => {
  phone(true, true)
  page.height = 3000
  page.view = 800
  const viewport = Object.assign(new EventTarget(), { height: 800, offsetTop: 0, scale: 1, width: 390, pageTop: 0, pageLeft: 0, offsetLeft: 0 })
  vi.stubGlobal('visualViewport', viewport)
  page.top = 1500
  render(<Keys />)
  const box = screen.getByRole('textbox')
  act(() => {
    box.focus()
    viewport.height = 420
    viewport.offsetTop = 380
    viewport.dispatchEvent(new Event('resize'))
  })
  expect(document.querySelector('[data-keyboard]')!.getAttribute('data-keyboard')).toBe('1')
  // What is fixed at the top and the bottom follows the part of the screen above the keyboard.
  expect(html.style.getPropertyValue('--screen-top')).toBe('380px')
  expect(html.style.getPropertyValue('--screen-h')).toBe('420px')

  act(() => {
    box.blur()
    viewport.height = 800
    viewport.offsetTop = 0
    viewport.dispatchEvent(new Event('resize'))
  })
  await frame()
  expect(document.querySelector('[data-keyboard]')!.getAttribute('data-keyboard')).toBe('0')
  expect(html.hasAttribute('data-screen-pinned')).toBe(false)
  expect(html.scrollTop).toBe(1500)
})

function Typing({ rows: ids }: { rows: string[] }) {
  const viewport = useRef<HTMLDivElement>(null)
  useKeepPlace({ viewport, placeKey: 'chat-1', rowAttr: 'data-row', tail: ids.at(-1)! })
  return (
    <div data-screen="">
      <div ref={viewport} data-list>
        <div>{ids.map((id) => <div key={id} data-row={id} />)}</div>
      </div>
      <textarea aria-label="输入" />
    </div>
  )
}

describe('the keyboard on a phone', () => {
  /** iOS: the layout keeps the screen's height under the keyboard, only the visual viewport shrinks. */
  const ios = () => {
    phone(true, true)
    even()
    page.view = 714
    const viewport = Object.assign(new EventTarget(), { height: 714, offsetTop: 0, scale: 1, width: 390, pageTop: 0, pageLeft: 0, offsetLeft: 0 })
    vi.stubGlobal('visualViewport', viewport)
    const to = (height: number): void => act(() => {
      const box = screen.getByRole('textbox')
      if (height < 714) box.focus()
      else box.blur()
      viewport.height = height
      viewport.dispatchEvent(new Event('resize'))
    })
    return { up: () => to(376), down: () => to(714) }
  }
  /** Where the newest line ends, in the same coordinates as the visible part of the screen. */
  const newestEnd = (): number => document.querySelector('[data-row="f"]')!.getBoundingClientRect().bottom

  it('keeps a reader on the newest line seeing it above the keyboard, and on it once the keyboard goes', async () => {
    const { up, down } = ios()
    render(<Typing rows={ROWS} />)
    expect(newestEnd()).toBe(714)

    up()
    await frame()
    expect(newestEnd()).toBeLessThanOrEqual(seen().top + seen().height)
    expect(newestEnd()).toBeGreaterThan(seen().top + seen().height - 200)

    down()
    await frame()
    expect(newestEnd()).toBe(714)
  })

  it('keeps the line a reader scrolled up to where it was, with the keyboard and after it', async () => {
    const { up, down } = ios()
    render(<Typing rows={ROWS} />)
    await drag(100)
    const before = offsetOf('a')

    up()
    await frame()
    expect(offsetOf('a')).toBe(before)

    down()
    await frame()
    expect(offsetOf('a')).toBe(before)
  })

  it('keeps a side chat on its newest line above the keyboard, and on it once the keyboard goes', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ user: { id: 'u1' } })))
    const { up, down } = ios()
    for (let index = 0; index < 6; index += 1) page.heights[sideRow(index)] = 200
    render(<SideChat count={6} />)
    const end = (): number => document.querySelector(`[data-row-id="${sideRow(5)}"]`)!.getBoundingClientRect().bottom
    expect(end()).toBe(714)

    up()
    await frame()
    expect(end()).toBeLessThanOrEqual(seen().top + seen().height)
    expect(end()).toBeGreaterThan(seen().top + seen().height - 200)

    down()
    await frame()
    expect(end()).toBe(714)
  })

  it('does not ask for older lines when the input is tapped on the newest one', async () => {
    ios()
    const onOlder = vi.fn()
    render(<Older onOlder={onOlder} />)
    // The document goes back to its top as the conversation takes its own
    // box, and the browser says so before the list has moved over.
    act(() => {
      screen.getByRole('textbox').focus()
      fireEvent.scroll(window)
    })
    await frame()
    expect(onOlder).not.toHaveBeenCalled()
  })

  it('lets a conversation scroll the page again once the input typed into went away without losing focus', async () => {
    ios()
    const { rerender } = render(<Shell chat={false} />)
    act(() => screen.getByRole('textbox', { name: '名字' }).focus())

    rerender(<Shell chat />)
    await frame()
    expect(newestEnd()).toBe(714)
    expect(html.scrollTop).toBe(1200 - 714)
  })
})

/** Something on screen that follows the keyboard, the way the app's shell always does. */
function Watcher() {
  useScreen()
  return null
}
/** A page with a field, or a conversation, under the same shell. */
function Shell({ chat }: { chat: boolean }) {
  return (
    <>
      <Watcher />
      {chat ? <Typing rows={ROWS} /> : <input aria-label="名字" />}
    </>
  )
}

function Older({ onOlder }: { onOlder: () => void }) {
  const viewport = useRef<HTMLDivElement>(null)
  useKeepPlace({ viewport, placeKey: 'chat-1', rowAttr: 'data-row', tail: 'f' })
  useListScroll(viewport, (scroller) => {
    if (scroller.scrollTop < 80) onOlder()
  })
  return (
    <div data-screen="">
      <div ref={viewport} data-list>
        <div>{ROWS.map((id) => <div key={id} data-row={id} />)}</div>
      </div>
      <textarea aria-label="输入" />
    </div>
  )
}

const sideRow = (index: number): string => (index % 2 === 0 ? `u-${index}` : `a-${index}`)
function SideChat({ count }: { count: number }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }))
  const [messages] = useState(() => {
    const at = new Date('2026-12-10T08:00:00Z')
    return Array.from({ length: count }, (_, index) => index % 2 === 0
      ? { id: sideRow(index), role: 'user' as const, content: [{ type: 'text' as const, text: '在吗' }], createdAt: at, metadata: { custom: { attachments: [], picks: [], reactions: [], messageIds: [`m${index}`], read: true } } }
      : { id: sideRow(index), role: 'assistant' as const, content: [{ type: 'text' as const, text: '在' }], createdAt: at, metadata: { custom: {} } })
  })
  const context = { taskId: 't1', view: EMPTY_VIEW, replaying: false, running: false, projectId: null, canSaveToProject: false, openSurface: () => undefined, answer: async () => undefined, mintPreview: async () => false, saveToProject: async () => undefined, toMain: async () => undefined, canToMain: false, retryDelivery: async () => undefined, install: async () => 'ok', pet: null } as TaskContextValue
  return (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <TaskContext.Provider value={context}>
          <div data-screen="">
            <Thread messages={messages} working={false} placeholder="说点什么" draftKey="side-k" onSend={async () => undefined} />
          </div>
        </TaskContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>
  )
}

describe('a box inside a page on a phone', () => {
  const thought = { height: 100, top: 0 }
  function Thinking({ lines }: { lines: number }) {
    const box = useRef<HTMLDivElement | null>(null)
    const attach = useCallback((node: HTMLDivElement | null) => {
      box.current = node
      if (!node) return
      Object.defineProperty(node, 'scrollHeight', { configurable: true, get: () => thought.height })
      Object.defineProperty(node, 'clientHeight', { configurable: true, get: () => 100 })
      Object.defineProperty(node, 'scrollTop', { configurable: true, get: () => thought.top, set: (value: number) => { thought.top = Math.max(0, Math.min(value, thought.height - 100)) } })
    }, [])
    const follow = useBoxScrollFollow(box, true, lines)
    return <div ref={attach} onScroll={follow.onScroll} />
  }

  it('lets a box of thinking follow its own end and leaves the page where the reader has it', () => {
    Object.assign(thought, { height: 100, top: 0 })
    page.height = 3000
    page.view = 800
    const { rerender } = render(<Thinking lines={1} />)
    window.scrollTo(0, 500)

    thought.height = 400
    rerender(<Thinking lines={2} />)
    expect(html.scrollTop).toBe(500)
    expect(thought.top).toBe(300)
  })
})

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
function routed(path: string, pattern: string, element: ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <TooltipProvider>
          <Routes>
            <Route path={pattern} element={element} />
          </Routes>
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}
const round = (id: string, seq: number, bubbles = 1): Round => ({ id, seq, user: { id: `u-${id}`, text: '在吗', attachments: [], reactions: [] }, process: null, status: 'done', bubbles: Array.from({ length: bubbles }, () => ({ kind: 'text' as const, text: '在' })), tasks: [] })
const fresh = (): QueryClient => new QueryClient({ defaultOptions: { queries: { retry: false } } })
function Main({ rounds, client }: { rounds: Round[]; client: QueryClient }) {
  return (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <MemoryRouter>
          <Conversation name="小白" portrait={null} state="idle" clip={null} rounds={rounds} liveRoundId={null} running={false} ask={null} sideChats={[]} taskId="m1" onOpenPage={() => undefined} onAnswer={async () => undefined} onStop={() => undefined} onSend={async () => undefined} />
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>
  )
}

describe('every chat page scrolls the document on a phone', () => {
  const tall = (): void => {
    page.height = 3000
    page.view = 800
  }

  it('the main conversation', () => {
    tall()
    render(<Main client={fresh()} rounds={[round('r1', 1), round('r2', 2)]} />)
    expect(html.scrollTop).toBe(2200)
  })

  it('a side chat', () => {
    tall()
    vi.stubGlobal('fetch', vi.fn(async () => json({ user: { id: 'u1' } })))
    const at = new Date('2026-12-10T08:00:00Z')
    const messages = [
      { id: 'u-1', role: 'user' as const, content: [{ type: 'text' as const, text: '在吗' }], createdAt: at, metadata: { custom: { attachments: [], picks: [], reactions: [], messageIds: ['u1'], read: true } } },
      { id: 'a-1', role: 'assistant' as const, content: [{ type: 'text' as const, text: '在' }], createdAt: at, metadata: { custom: {} } },
    ]
    const context = { taskId: 't1', view: EMPTY_VIEW, replaying: false, running: false, projectId: null, canSaveToProject: false, openSurface: () => undefined, answer: async () => undefined, mintPreview: async () => false, saveToProject: async () => undefined, toMain: async () => undefined, canToMain: false, retryDelivery: async () => undefined, install: async () => 'ok', pet: null } as TaskContextValue
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TooltipProvider>
          <TaskContext.Provider value={context}>
            <Thread messages={messages} working={false} placeholder="说点什么" draftKey="side-a" onSend={async () => undefined} />
          </TaskContext.Provider>
        </TooltipProvider>
      </QueryClientProvider>,
    )
    expect(html.scrollTop).toBe(2200)
  })

  const message = (seq: number) => ({ id: `m${seq}`, seq, role: 'user', text: `第 ${seq} 条`, createdAt: '2026-12-10T08:00:00Z', mine: seq % 2 === 0, read: true, attachments: [], agent: false, agentName: null, notice: null, noticeArg: null, reactions: [] })

  it('a private chat', async () => {
    tall()
    setCacheOwner('u1')
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
      if (url.endsWith('/notes')) return json({ pinned: [], memories: [] })
      if (url.endsWith('/brief')) return json({ text: '' })
      if (url.includes('/api/auth/me')) return json({ user: { id: 'u1' } })
      if (url.includes('/api/agent')) return json({ agent: { name: '小灰', state: 'idle', unread: 0, mainChatId: 'm1' }, chats: [], tasks: [] })
      if (url.includes('/api/notifications')) return json({ unread: 0, notifications: [] })
      if (url.includes('/api/pets')) return json({ pets: [] })
      if (url.includes('/api/contacts')) return json({ contacts: [], requests: [] })
      if (url.endsWith('/api/dms')) return json({ dms: [] })
      return json({ dm: { id: 'd1', taskId: 't1', peer: { userId: 'u2', name: '林', username: 'lin', image: null, humanButton: 'may' }, takeoverUntil: 0, humanAsked: false, peerTakeover: false, introSeen: true, typing: false, typingName: null, messages: [message(1), message(2)], mayAskHuman: true } })
    }))
    const { DmPage } = await import('../src/features/friends/dm-page')
    routed('/dm/t1', '/dm/:taskId', <DmPage />)
    await screen.findByText('第 2 条')
    expect(html.scrollTop).toBe(2200)
  })

  it('a group chat', async () => {
    tall()
    setCacheOwner('u1')
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
      if (url.includes('/api/auth/me')) return json({ user: { id: 'u1' } })
      if (url.includes('/api/groups/g1/limits')) return json({ tiers: [], limit: null })
      if (url.includes('/api/groups/g1')) {
        const me = { userId: 'u1', name: '我', username: 'me', joined: true, code: 'user:u1', agentName: '我的小灰', agentCode: 'lulu:u1', image: null, owner: true }
        const messages = [message(1), message(2)].map((one) => ({ ...one, sender: { userId: 'u1', name: '我', agentName: null, image: null }, mentions: [] }))
        return json({ group: { id: 'g1', taskId: 'task-1', name: '周五午饭', ownerId: 'u1', owner: true, joined: true, muted: false, trusted: false, members: [me], myLimit: null, avgPoints: 1, tiers: [], typing: [], messages } })
      }
      return json({})
    }))
    const { GroupPage } = await import('../src/features/groups/group-page')
    routed('/group/g1', '/group/:groupId', <GroupPage />)
    await screen.findByText('第 2 条')
    expect(html.scrollTop).toBe(2200)
  })
})

describe('the capsules on a phone follow the window', () => {
  it('counts what came in below a reader who scrolled up, and taking it lands on the newest line', async () => {
    page.height = 3000
    page.view = 800
    const client = fresh()
    const view = render(<Main client={client} rounds={[round('r1', 1), round('r2', 2)]} />)
    expect(html.scrollTop).toBe(2200)
    await drag(1000)

    page.height = 3400
    view.rerender(<Main client={client} rounds={[round('r1', 1), round('r2', 2), round('r3', 3, 2)]} />)
    expect(html.scrollTop).toBe(1000)
    const capsule = document.querySelector<HTMLButtonElement>('[data-new-capsule]')!
    expect(capsule.textContent).toContain('2')

    fireEvent.click(capsule)
    expect(html.scrollTop).toBe(2600)
    expect(document.querySelector('[data-new-capsule]')).toBeNull()
  })

  it('takes a reader to the line that mentions them in a group, then lets the capsule go', async () => {
    setCacheOwner('u1')
    page.view = 800
    for (let seq = 1; seq <= 8; seq += 1) page.heights[String(seq)] = 300
    const said = (seq: number, mentions: Array<{ token: string; name: string; agent: boolean; gone: boolean }> = []) => ({ id: `m${seq}`, seq, role: 'user', text: `第 ${seq} 条`, createdAt: '2026-12-10T08:00:00Z', mine: false, read: false, attachments: [], agent: false, agentName: null, notice: null, noticeArg: null, reactions: [], sender: { userId: 'u2', name: '林', agentName: null, image: null }, mentions })
    const messages = [1, 2, 3, 4, 5, 6, 7, 8].map((seq) => said(seq, seq === 4 ? [{ token: 'user:u1', name: '我', agent: false, gone: false }] : []))
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
      if (url.includes('/api/auth/me')) return json({ user: { id: 'u1', username: 'me', role: 'member' } })
      if (url.includes('/api/groups/g1/limits')) return json({ tiers: [], limit: null })
      if (url.includes('/api/groups/g1/messages')) return json({ messages: [] })
      if (url.includes('/api/groups/g1')) {
        const members = [
          { userId: 'u1', name: '我', username: 'me', joined: true, code: 'user:u1', agentName: '我的小灰', agentCode: 'lulu:u1', image: null, owner: false, me: true },
          { userId: 'u2', name: '林', username: 'lin', joined: true, code: 'user:u2', agentName: '林的噜噜', agentCode: 'lulu:u2', image: null, owner: true, me: false },
        ]
        return json({ group: { id: 'g1', taskId: 'task-1', name: '周五午饭', ownerId: 'u2', owner: false, joined: true, muted: false, trusted: false, members, myLimit: null, avgPoints: 1, tiers: [], typing: [], readSeq: 3, unread: 5, firstUnreadId: 'm4', firstUnreadSeq: 4, messages } })
      }
      return json({})
    }))
    const { GroupPage } = await import('../src/features/groups/group-page')
    routed('/group/g1', '/group/:groupId', <GroupPage />)
    await screen.findByText('第 8 条')
    expect(html.scrollTop).toBe(1600)
    const capsule = await waitFor(() => {
      const found = document.querySelector<HTMLButtonElement>('[data-mention-capsule]')
      expect(found).not.toBeNull()
      return found!
    })

    fireEvent.click(capsule)
    // The line above the mention lands just under the top of the window.
    await waitFor(() => {
      const line = document.querySelector('[data-mention-line="m4"]')!.getBoundingClientRect().top
      expect(line).toBeGreaterThanOrEqual(0)
      expect(line).toBeLessThan(100)
    })
    await waitFor(() => expect(document.querySelector('[data-mention-capsule]')).toBeNull())
  })
})
