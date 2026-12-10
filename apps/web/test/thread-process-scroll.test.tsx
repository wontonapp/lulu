// @vitest-environment jsdom
import type { ReactNode } from 'react'
import type { ThreadMessageLike } from '@assistant-ui/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { ReasoningRow } from '../src/features/chat/process-group'
import {
  BOTTOM_THRESHOLD,
  INITIAL_FOLLOW_STATE,
  isNearBottom,
  nextFollowOnScroll,
  shouldFollowContent,
  shouldShowScrollButton,
  syncFollowAtBottom,
} from '../src/features/chat/scroll-follow'
import { forgetPlaces, savePlace } from '../src/features/chat/keep-place'
import { TaskContext, type TaskContextValue } from '../src/features/chat/task-context'
import { Thread } from '../src/features/chat/thread'
import { useThreadScrollAnchor, type PreserveScrollAnchor } from '../src/features/chat/use-scroll-follow'
import { EMPTY_VIEW, foldEvents, type TaskView, type WireEvent } from '../src/lib/task-view'
import { toThreadMessages } from '../src/lib/thread-messages'

function buildEvents(seqRef: { n: number }, items: Array<[string, Record<string, unknown>]>): WireEvent[] {
  return items.map(([kind, payload]) => {
    seqRef.n += 1
    return {
      seq: seqRef.n,
      ts: new Date(Date.UTC(2026, 11, 7, 8, 0, seqRef.n)).toISOString(),
      kind,
      payload: { taskId: 't-proc', ...payload },
    }
  })
}

function liveWorkSequence(): WireEvent[] {
  const seq = { n: 0 }
  return buildEvents(seq, [
    ['message.user', { messageId: 'u1', text: 'build page' }],
    ['task.status', { status: 'running' }],
    ['task.reasoning', { messageId: 'a1', text: 'first inspect layout' }],
    ['task.reasoning_end', { messageId: 'a1', durationMs: 1200 }],
    ['plan.updated', { steps: [{ id: 's1', title: 'step-one', status: 'done' }, { id: 's2', title: 'step-two', status: 'running' }] }],
    ['tool.call', { callId: 'c1', name: 'file_list', args: { path: '.' } }],
    ['tool.result', { callId: 'c1', ok: true, result: { entries: ['index.html'] } }],
    ['step.started', { stepId: 's2', title: 'step-two' }],
    ['tool.call', { callId: 'c2', name: 'file_write', args: { path: 'public/index.html', content: '<html/>' } }],
    ['tool.result', { callId: 'c2', ok: true, result: { ok: true } }],
    ['task.token', { messageId: 'a1', text: 'final answer body' }],
  ])
}

function makeTaskContext(view: TaskView, running: boolean, taskId = 't-proc'): TaskContextValue {
  return {
    taskId,
    view,
    replaying: false,
    running,
    projectId: null,
    canSaveToProject: false,
    openSurface: () => undefined,
    answer: async () => undefined,
    mintPreview: async () => false,
    saveToProject: async () => undefined,
    toMain: async () => undefined,
    canToMain: false,
  retryDelivery: async () => undefined,
    install: async () => 'ok',
    pet: null,
  } as TaskContextValue
}

function mockScrollMetrics(node: HTMLElement, state: { scrollTop: number; scrollHeight: number; clientHeight: number }): void {
  Object.defineProperty(node, 'scrollTop', {
    configurable: true,
    get: () => state.scrollTop,
    set: (value: number) => {
      state.scrollTop = Math.max(0, Math.min(value, Math.max(0, state.scrollHeight - state.clientHeight)))
    },
  })
  Object.defineProperty(node, 'scrollHeight', { configurable: true, get: () => state.scrollHeight })
  Object.defineProperty(node, 'clientHeight', { configurable: true, get: () => state.clientHeight })
}

let resizeObservers: Array<{ callback: ResizeObserverCallback; targets: Set<Element> }> = []

function triggerResize(): void {
  for (const entry of resizeObservers) {
    if (entry.targets.size > 0) entry.callback([], {} as ResizeObserver)
  }
}

beforeEach(() => {
  resizeObservers = []
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private entry: { callback: ResizeObserverCallback; targets: Set<Element> }
      constructor(callback: ResizeObserverCallback) {
        this.entry = { callback, targets: new Set() }
        resizeObservers.push(this.entry)
      }
      observe(target: Element): void {
        this.entry.targets.add(target)
      }
      unobserve(target: Element): void {
        this.entry.targets.delete(target)
      }
      disconnect(): void {
        this.entry.targets.clear()
      }
    },
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ user: { id: 'u1', username: 'u1', role: 'member' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    ),
  )
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('single main process per turn', () => {
  it('wraps thinking, plan, tools, step headings and prose into one live process block, then separates final answer when done', () => {
    const view = foldEvents(liveWorkSequence())

    const liveContent = toThreadMessages(view, true)[1]!.content as readonly {
      type: string
      text?: string
      data?: { parts: { kind: string }[]; steps: number; live?: boolean }
    }[]
    expect(liveContent.filter((part) => part.type === 'data-process')).toHaveLength(1)
    expect(liveContent.map((part) => part.type)).toEqual(['data-process'])
    expect(liveContent[0]!.data?.live).toBe(true)
    expect(liveContent[0]!.data?.steps).toBe(2)
    expect(liveContent[0]!.data?.parts.map((part) => part.kind)).toEqual([
      'reasoning',
      'plan',
      'tool',
      'step',
      'tool',
      'text',
    ])

    const doneView = foldEvents([
      ...liveWorkSequence(),
      { seq: 99, ts: new Date(Date.UTC(2026, 11, 7, 8, 1, 0)).toISOString(), kind: 'task.status', payload: { taskId: 't-proc', status: 'done' } },
    ])
    const doneContent = toThreadMessages(doneView, false)[1]!.content as readonly {
      type: string
      text?: string
      data?: { parts: { kind: string }[]; steps: number; live?: boolean }
    }[]
    expect(doneContent.map((part) => part.type)).toEqual(['data-process', 'text'])
    expect(doneContent[0]!.data?.live).toBeUndefined()
    expect(doneContent[0]!.data?.parts.map((part) => part.kind)).toEqual(['reasoning', 'plan', 'tool', 'step', 'tool'])
    expect(doneContent[1]!.text).toBe('final answer body')
  })

  it('keeps reasoning-only turns outside a process shell while live and finished, converging once a tool arrives', () => {
    const seq = { n: 0 }
    const thinkingOnly = buildEvents(seq, [
      ['message.user', { messageId: 'u1', text: 'compute' }],
      ['task.status', { status: 'running' }],
      ['task.reasoning', { messageId: 'a1', text: 'step through math' }],
    ])
    const streamingReasoning = toThreadMessages(foldEvents(thinkingOnly), true)[1]!.content as readonly { type: string }[]
    expect(streamingReasoning.map((part) => part.type)).toEqual(['data-reasoning'])

    const withAnswer = [
      ...thinkingOnly,
      ...buildEvents(seq, [
        ['task.reasoning_end', { messageId: 'a1', durationMs: 800 }],
        ['task.token', { messageId: 'a1', text: 'direct answer' }],
      ]),
    ]
    const liveParts = toThreadMessages(foldEvents(withAnswer), true)[1]!.content as readonly { type: string; text?: string }[]
    const doneParts = toThreadMessages(foldEvents(withAnswer), false)[1]!.content as readonly { type: string; text?: string }[]
    expect(liveParts.map((part) => part.type)).toEqual(['data-reasoning', 'text'])
    expect(doneParts.map((part) => part.type)).toEqual(['data-reasoning', 'text'])
    expect(liveParts[1]!.text).toBe('direct answer')
    expect(doneParts[1]!.text).toBe('direct answer')

    const withTool = [
      ...thinkingOnly,
      ...buildEvents(seq, [
        ['task.reasoning_end', { messageId: 'a1', durationMs: 800 }],
        ['tool.call', { callId: 'c1', name: 'file_list', args: { path: '.' } }],
      ]),
    ]
    const converged = toThreadMessages(foldEvents(withTool), true)[1]!.content as readonly {
      type: string
      data?: { parts: { kind: string }[] }
    }[]
    expect(converged.map((part) => part.type)).toEqual(['data-process'])
    expect(converged[0]!.data?.parts.map((part) => part.kind)).toEqual(['reasoning', 'tool'])
  })
})

describe('scroll-follow state logic', () => {
  it('detects bottom within the 32px threshold', () => {
    expect(isNearBottom({ scrollTop: 500, scrollHeight: 1000, clientHeight: 500 })).toBe(true)
    expect(isNearBottom({ scrollTop: 500 - BOTTOM_THRESHOLD, scrollHeight: 1000, clientHeight: 500 })).toBe(true)
    expect(isNearBottom({ scrollTop: 500 - BOTTOM_THRESHOLD - 1, scrollHeight: 1000, clientHeight: 500 })).toBe(false)
  })

  it('follows new content at bottom, stops after upward scroll, and resumes once back near bottom', () => {
    let state = syncFollowAtBottom({ scrollTop: 400, scrollHeight: 1000, clientHeight: 600 })
    expect(shouldFollowContent(state)).toBe(true)

    // New content grows scrollHeight before scrollTop catches up: keep following.
    state = nextFollowOnScroll(state, { scrollTop: 400, scrollHeight: 1120, clientHeight: 600 })
    expect(shouldFollowContent(state)).toBe(true)

    // Sync after auto-scroll catches up to bottom.
    state = syncFollowAtBottom({ scrollTop: 520, scrollHeight: 1120, clientHeight: 600 })

    // Reader scrolls upward away from bottom: stop following and show button.
    const scrolledUp = { scrollTop: 320, scrollHeight: 1120, clientHeight: 600 }
    state = nextFollowOnScroll(state, scrolledUp)
    expect(shouldFollowContent(state)).toBe(false)
    expect(shouldShowScrollButton(state, scrolledUp)).toBe(true)

    // More content arrives while scrolled up: still do not follow.
    const moreContent = { scrollTop: 320, scrollHeight: 1300, clientHeight: 600 }
    state = nextFollowOnScroll(state, moreContent)
    expect(shouldFollowContent(state)).toBe(false)
    expect(shouldShowScrollButton(state, moreContent)).toBe(true)

    // Reader scrolls back within 32px of bottom: resume following and hide button.
    const backNearBottom = { scrollTop: 680, scrollHeight: 1300, clientHeight: 600 }
    state = nextFollowOnScroll(state, backNearBottom)
    expect(shouldFollowContent(state)).toBe(true)
    expect(shouldShowScrollButton(state, backNearBottom)).toBe(false)
  })

  it('drops following if initial unmeasured state is far from bottom', () => {
    const state = nextFollowOnScroll(INITIAL_FOLLOW_STATE, { scrollTop: 100, scrollHeight: 1200, clientHeight: 500 })
    expect(state.following).toBe(false)
  })

  it('stops following on gentle upward scroll inside 32px threshold while tolerating shrink clamp and bottom bounce', () => {
    let state = syncFollowAtBottom({ scrollTop: 800, scrollHeight: 1300, clientHeight: 500 })

    // Gentle upward scroll of 15px (still within 32px): must stop following without flashing the jump button.
    const gentleUp = { scrollTop: 785, scrollHeight: 1300, clientHeight: 500 }
    state = nextFollowOnScroll(state, gentleUp)
    expect(shouldFollowContent(state)).toBe(false)
    expect(shouldShowScrollButton(state, gentleUp)).toBe(false)

    // A redundant scroll event at the same offset while still within 32px must not re-enable following.
    state = nextFollowOnScroll(state, { scrollTop: 785, scrollHeight: 1305, clientHeight: 500 })
    expect(shouldFollowContent(state)).toBe(false)

    // Another gentle upward step crosses 32px: jump button appears.
    const pastThreshold = { scrollTop: 760, scrollHeight: 1305, clientHeight: 500 }
    state = nextFollowOnScroll(state, pastThreshold)
    expect(shouldFollowContent(state)).toBe(false)
    expect(shouldShowScrollButton(state, pastThreshold)).toBe(true)

    // Scrolling back down into the 32px zone resumes following.
    const scrollBack = { scrollTop: 790, scrollHeight: 1305, clientHeight: 500 }
    state = nextFollowOnScroll(state, scrollBack)
    expect(shouldFollowContent(state)).toBe(true)
    expect(shouldShowScrollButton(state, scrollBack)).toBe(false)

    // Content shrink at bottom clamps scrollTop down with 0 distance from bottom: keep following.
    state = syncFollowAtBottom({ scrollTop: 800, scrollHeight: 1300, clientHeight: 500 })
    state = nextFollowOnScroll(state, { scrollTop: 700, scrollHeight: 1200, clientHeight: 500 })
    expect(shouldFollowContent(state)).toBe(true)

    // macOS overscroll bounce past bottom and back to max scrollTop: keep following.
    state = nextFollowOnScroll(state, { scrollTop: 712, scrollHeight: 1200, clientHeight: 500 })
    state = nextFollowOnScroll(state, { scrollTop: 700, scrollHeight: 1200, clientHeight: 500 })
    expect(shouldFollowContent(state)).toBe(true)
  })
})

describe('thread main process toggle and scroll-follow UI', () => {
  const sharedClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  function mountThread(
    view: TaskView,
    running: boolean,
    options: {
      taskId?: string
      draftKey?: string
      empty?: ReactNode
      onOlder?: () => void
      fetchingOlder?: boolean
      messages?: ThreadMessageLike[]
      footer?: ReactNode
    } = {},
  ) {
    const messages = options.messages ?? toThreadMessages(view, running)
    return (
      <QueryClientProvider client={sharedClient}>
        <TooltipProvider>
          <TaskContext.Provider value={makeTaskContext(view, running, options.taskId ?? 't-proc')}>
            <Thread
              messages={messages}
              working={running}
              placeholder="input"
              onSend={vi.fn(async () => undefined)}
              draftKey={options.draftKey ?? 'side-test'}
              empty={options.empty}
              onOlder={options.onOlder}
              fetchingOlder={options.fetchingOlder}
              {...(options.footer ? { renderLastAssistantFooter: () => options.footer } : {})}
            />
          </TaskContext.Provider>
        </TooltipProvider>
      </QueryClientProvider>
    )
  }

  it('stamps the reader’s own side-chat line inside its bubble and puts where it came from underneath', () => {
    const at = new Date(2026, 11, 7, 9, 7)
    const messages: ThreadMessageLike[] = [
      { id: 'u-1', role: 'user', content: [{ type: 'text', text: 'from outside' }], createdAt: at, metadata: { custom: { attachments: [], picks: [], reactions: [], messageIds: ['m1'], read: true, originChannel: 'outside-app' } } },
      { id: 'a-1', role: 'assistant', content: [{ type: 'text', text: 'reply body' }], createdAt: at, metadata: { custom: { channel: 'outside-app' } } },
    ]
    const { container } = render(mountThread(EMPTY_VIEW, false, { messages }))

    const bubbles = container.querySelectorAll<HTMLElement>('[data-bubble]')
    expect(bubbles).toHaveLength(2)
    const [own, reply] = [bubbles[0]!, bubbles[1]!]
    expect(own.textContent).toContain('from outside')
    const stamp = own.querySelector('[data-bubble-meta]')!
    expect(stamp.getAttribute('data-delivery')).toBe('read')
    expect(stamp.querySelector('time')?.getAttribute('datetime')).toBe(at.toISOString())
    // The delivery state lives in the bubble only, not in a second row.
    expect(container.querySelectorAll('[data-delivery]')).toHaveLength(1)

    // An unknown channel is shown by its id, so the mark can be found without naming a platform.
    const marks = [...container.querySelectorAll<HTMLElement>('span')].filter((node) => node.textContent?.trim() === 'outside-app' && !node.closest('[data-bubble]'))
    const after = (first: Element, second: Element): boolean => (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    expect(marks).toHaveLength(2)
    expect(after(own, marks[0]!)).toBe(true)
    expect(after(reply, marks[1]!)).toBe(true)
  })

  it('stays folded through live updates until opened, and folds again when finished', () => {
    const events = liveWorkSequence()
    const view1 = foldEvents(events)
    const rendered = render(mountThread(view1, true))

    const processBlocks = rendered.container.querySelectorAll('[data-process-block]')
    expect(processBlocks).toHaveLength(1)
    const header = processBlocks[0]!.querySelector('button')!
    // Running, it is one line: nothing of the plan or the steps shows until asked.
    expect(header.getAttribute('aria-expanded')).toBe('false')
    expect(processBlocks[0]!.querySelector('[data-plan-card]')).toBeNull()

    // New live event arrives: it does not open by itself.
    const view2 = foldEvents([
      ...events,
      { seq: 50, ts: new Date(Date.UTC(2026, 11, 7, 8, 0, 50)).toISOString(), kind: 'tool.call', payload: { taskId: 't-proc', callId: 'c3', name: 'file_read', args: { path: 'public/index.html' } } },
    ])
    rendered.rerender(mountThread(view2, true))
    expect(rendered.container.querySelector('[data-process-block] button')!.getAttribute('aria-expanded')).toBe('false')

    // Re-open while live, then finish the turn: auto-collapses to one line.
    fireEvent.click(rendered.container.querySelector('[data-process-block] button')!)
    expect(rendered.container.querySelector('[data-process-block] button')!.getAttribute('aria-expanded')).toBe('true')
    rendered.rerender(mountThread(view2, false))
    expect(rendered.container.querySelector('[data-process-block] button')!.getAttribute('aria-expanded')).toBe('false')
  })

  it('auto-follows viewport at bottom, pauses on upward scroll with button, and resumes on button click', async () => {
    const events = liveWorkSequence()
    const view1 = foldEvents(events)
    const rendered = render(mountThread(view1, true))
    const viewport = rendered.container.querySelector<HTMLDivElement>('[data-thread-viewport]')!
    const metrics = { scrollTop: 0, scrollHeight: 1200, clientHeight: 500 }
    mockScrollMetrics(viewport, metrics)

    // New live content arrives while following: scrolls to bottom.
    metrics.scrollHeight = 1400
    const view2 = foldEvents([
      ...events,
      { seq: 51, ts: new Date(Date.UTC(2026, 11, 7, 8, 0, 51)).toISOString(), kind: 'task.token', payload: { taskId: 't-proc', messageId: 'a1', text: ' more' } },
    ])
    rendered.rerender(mountThread(view2, true))
    expect(metrics.scrollTop).toBe(900)

    // User scrolls up: stop following and render back-to-latest button.
    metrics.scrollTop = 300
    fireEvent.scroll(viewport)
    // More live content arrives while scrolled up: viewport stays at 300.
    metrics.scrollHeight = 1700
    const view3 = foldEvents([
      ...events,
      { seq: 51, ts: new Date(Date.UTC(2026, 11, 7, 8, 0, 51)).toISOString(), kind: 'task.token', payload: { taskId: 't-proc', messageId: 'a1', text: ' more' } },
      { seq: 52, ts: new Date(Date.UTC(2026, 11, 7, 8, 0, 52)).toISOString(), kind: 'task.token', payload: { taskId: 't-proc', messageId: 'a1', text: ' output' } },
      { seq: 54, ts: new Date(Date.UTC(2026, 11, 7, 8, 0, 54)).toISOString(), kind: 'message.assistant', payload: { taskId: 't-proc', messageId: 'a2', state: 'end', text: 'next reply' } },
    ])
    rendered.rerender(mountThread(view3, true, { messages: [...toThreadMessages(view3, true), { id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'next reply' }], createdAt: new Date(), status: { type: 'complete', reason: 'stop' } } as ThreadMessageLike] }))
    expect(metrics.scrollTop).toBe(300)
    expect(rendered.container.textContent).toContain('next reply')
    const jumpButton = await waitFor(() => {
      const found = rendered.container.querySelector<HTMLButtonElement>('button[data-scroll-latest]')
      expect(found).not.toBeNull()
      return found!
    })

    // Click back-to-latest button: jumps to bottom and resumes following.
    fireEvent.click(jumpButton!)
    expect(metrics.scrollTop).toBe(1200)
    await waitFor(() => expect(rendered.container.querySelector('button[data-scroll-latest]')).toBeNull())

    metrics.scrollHeight = 1900
    const view4 = foldEvents([
      ...events,
      { seq: 51, ts: new Date(Date.UTC(2026, 11, 7, 8, 0, 51)).toISOString(), kind: 'task.token', payload: { taskId: 't-proc', messageId: 'a1', text: ' more' } },
      { seq: 52, ts: new Date(Date.UTC(2026, 11, 7, 8, 0, 52)).toISOString(), kind: 'task.token', payload: { taskId: 't-proc', messageId: 'a1', text: ' output' } },
      { seq: 53, ts: new Date(Date.UTC(2026, 11, 7, 8, 0, 53)).toISOString(), kind: 'task.token', payload: { taskId: 't-proc', messageId: 'a1', text: ' again' } },
    ])
    rendered.rerender(mountThread(view4, true))
    expect(metrics.scrollTop).toBe(1400)
  })

  it('clears the arrival capsule when the reader manually returns to the bottom', async () => {
    const view = foldEvents(liveWorkSequence())
    const rendered = render(mountThread(view, true))
    const viewport = rendered.container.querySelector<HTMLDivElement>('[data-thread-viewport]')!
    const metrics = { scrollTop: 900, scrollHeight: 1200, clientHeight: 500 }
    mockScrollMetrics(viewport, metrics)
    metrics.scrollTop = 300
    fireEvent.scroll(viewport)
    rendered.rerender(mountThread(view, true, { messages: [...toThreadMessages(view, true), { id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'new' }], createdAt: new Date(), status: { type: 'complete', reason: 'stop' } } as ThreadMessageLike] }))
    await waitFor(() => expect(rendered.container.querySelector('button[data-scroll-latest]')).not.toBeNull())
    metrics.scrollTop = 900
    fireEvent.scroll(viewport)
    await waitFor(() => expect(rendered.container.querySelector('button[data-scroll-latest]')).toBeNull())
  })

  it('does not count older history prepended above while scrolled up', async () => {
    forgetPlaces()
    const view = foldEvents(liveWorkSequence())
    const base = toThreadMessages(view, true)
    const rendered = render(mountThread(view, true, { messages: base }))
    const viewport = rendered.container.querySelector<HTMLDivElement>('[data-thread-viewport]')!
    const metrics = { scrollTop: 300, scrollHeight: 1200, clientHeight: 500 }
    mockScrollMetrics(viewport, metrics)
    fireEvent.scroll(viewport)
    const older = [{ id: 'old-1', role: 'assistant', content: [{ type: 'text', text: 'older' }], createdAt: new Date(Date.UTC(2026, 11, 6)), status: { type: 'complete', reason: 'stop' } } as ThreadMessageLike]
    rendered.rerender(mountThread(view, true, { messages: [...older, ...base] }))
    await new Promise((done) => setTimeout(done, 30))
    expect(rendered.container.querySelector('button[data-scroll-latest]')).toBeNull()
  })

  it('does not count another chat history after switching', async () => {
    const view = foldEvents(liveWorkSequence())
    const rendered = render(mountThread(view, true, { draftKey: 'a' }))
    const viewport = rendered.container.querySelector<HTMLDivElement>('[data-thread-viewport]')!
    const metrics = { scrollTop: 300, scrollHeight: 1200, clientHeight: 500 }
    mockScrollMetrics(viewport, metrics)
    fireEvent.scroll(viewport)
    savePlace('thread:b', { following: false, row: 'a1', offset: 0, tail: '' })
    const more = [{ id: 'b-1', role: 'assistant', content: [{ type: 'text', text: 'b' }], createdAt: new Date(), status: { type: 'complete', reason: 'stop' } } as ThreadMessageLike]
    rendered.rerender(mountThread(view, true, { draftKey: 'b', messages: [...toThreadMessages(view, true), ...more] }))
    await new Promise((done) => setTimeout(done, 30))
    expect(rendered.container.querySelector('button[data-scroll-latest]')).toBeNull()
  })

  it('follows live reasoning box at bottom and pauses when reader scrolls up', () => {
    const rendered = render(
      <TaskContext.Provider value={makeTaskContext(EMPTY_VIEW, true)}>
        <ReasoningRow part={{ kind: 'reasoning', messageId: 'a1', text: 'line 1', done: false }} />
      </TaskContext.Provider>,
    )
    fireEvent.click(rendered.container.querySelector('button[aria-expanded]')!)
    const box = rendered.container.querySelector<HTMLDivElement>('[data-reasoning-scroll]')!
    const metrics = { scrollTop: 0, scrollHeight: 600, clientHeight: 200 }
    mockScrollMetrics(box, metrics)

    metrics.scrollHeight = 700
    rendered.rerender(
      <TaskContext.Provider value={makeTaskContext(EMPTY_VIEW, true)}>
        <ReasoningRow part={{ kind: 'reasoning', messageId: 'a1', text: 'line 1\nline 2', done: false }} />
      </TaskContext.Provider>,
    )
    expect(metrics.scrollTop).toBe(500)

    // Scroll up inside the reasoning box: stays put when text grows.
    metrics.scrollTop = 100
    fireEvent.scroll(box)
    metrics.scrollHeight = 900
    rendered.rerender(
      <TaskContext.Provider value={makeTaskContext(EMPTY_VIEW, true)}>
        <ReasoningRow part={{ kind: 'reasoning', messageId: 'a1', text: 'line 1\nline 2\nline 3', done: false }} />
      </TaskContext.Provider>,
    )
    expect(metrics.scrollTop).toBe(100)

    // Scroll back near bottom: resumes following.
    metrics.scrollTop = 690
    fireEvent.scroll(box)
    metrics.scrollHeight = 1050
    rendered.rerender(
      <TaskContext.Provider value={makeTaskContext(EMPTY_VIEW, true)}>
        <ReasoningRow part={{ kind: 'reasoning', messageId: 'a1', text: 'line 1\nline 2\nline 3\nline 4', done: false }} />
      </TaskContext.Provider>,
    )
    expect(metrics.scrollTop).toBe(850)
  })

  it('preserves the clicked process header vertical position without jumping when folding or unfolding', () => {
    const view = foldEvents(liveWorkSequence())
    const rendered = render(mountThread(view, true))
    const viewport = rendered.container.querySelector<HTMLDivElement>('[data-thread-viewport]')!
    const metrics = { scrollTop: 400, scrollHeight: 1600, clientHeight: 500 }
    mockScrollMetrics(viewport, metrics)

    const header = rendered.container.querySelector<HTMLButtonElement>('[data-process-block] button')!
    fireEvent.click(header)
    header.getBoundingClientRect = () =>
      ({ top: header.getAttribute('aria-expanded') === 'true' ? 140 : 210, bottom: 170, left: 0, right: 300, width: 300, height: 30, x: 0, y: 140, toJSON: () => ({}) }) as DOMRect

    // Collapse: header shifted by +70px, scrollTop compensates by +70px instead of jumping to bottom.
    fireEvent.click(header)
    expect(header.getAttribute('aria-expanded')).toBe('false')
    expect(metrics.scrollTop).toBe(470)

    // Re-expand: header shifted by -70px, scrollTop compensates back to 400.
    fireEvent.click(header)
    expect(header.getAttribute('aria-expanded')).toBe('true')
    expect(metrics.scrollTop).toBe(400)
  })

  it('does not pull reader back to bottom during gentle upward scroll interleaved with live updates and content resize', async () => {
    const events = liveWorkSequence()
    const view1 = foldEvents(events)
    const rendered = render(mountThread(view1, true))
    const viewport = rendered.container.querySelector<HTMLDivElement>('[data-thread-viewport]')!
    const metrics = { scrollTop: 0, scrollHeight: 1300, clientHeight: 500 }
    mockScrollMetrics(viewport, metrics)

    // Content height grows via ResizeObserver without messages changing: follows to bottom.
    metrics.scrollHeight = 1400
    act(() => triggerResize())
    expect(metrics.scrollTop).toBe(900)

    // Gentle upward scroll (15px per step) interleaved with streaming updates & content growth.
    metrics.scrollTop = 885
    fireEvent.scroll(viewport)
    metrics.scrollHeight = 1460
    rendered.rerender(
      mountThread(
        foldEvents([...events, { seq: 62, ts: new Date(Date.UTC(2026, 11, 7, 8, 1, 2)).toISOString(), kind: 'message.assistant', payload: { taskId: 't-proc', messageId: 'a2', state: 'end', text: 'next reply' } }]),
        true,
      ),
    )
    act(() => triggerResize())
    expect(metrics.scrollTop).toBe(885)

    // Continue gentle upward scroll: still not pulled back, and jump button appears once >32px from bottom.
    metrics.scrollTop = 870
    fireEvent.scroll(viewport)
    metrics.scrollHeight = 1520
    act(() => triggerResize())
    expect(metrics.scrollTop).toBe(870)
    rendered.rerender(mountThread(foldEvents([...events, { seq: 90, ts: new Date().toISOString(), kind: 'task.token', payload: { taskId: 't-proc', messageId: 'a2', text: 'new' } }]), true, { messages: [...toThreadMessages(foldEvents([...events, { seq: 90, ts: new Date().toISOString(), kind: 'task.token', payload: { taskId: 't-proc', messageId: 'a2', text: 'new' } }]), true), { id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'new' }], createdAt: new Date(), status: { type: 'complete', reason: 'stop' } } as ThreadMessageLike] }))
    await waitFor(() => expect(rendered.container.querySelector('button[data-scroll-latest]')).not.toBeNull())
  })

  it('does not pull reader back on gentle upward scroll inside live reasoning box', () => {
    const rendered = render(
      <TaskContext.Provider value={makeTaskContext(EMPTY_VIEW, true)}>
        <ReasoningRow part={{ kind: 'reasoning', messageId: 'a1', text: 'line 1', done: false }} />
      </TaskContext.Provider>,
    )
    fireEvent.click(rendered.container.querySelector('button[aria-expanded]')!)
    const box = rendered.container.querySelector<HTMLDivElement>('[data-reasoning-scroll]')!
    const metrics = { scrollTop: 0, scrollHeight: 600, clientHeight: 200 }
    mockScrollMetrics(box, metrics)

    metrics.scrollHeight = 700
    rendered.rerender(
      <TaskContext.Provider value={makeTaskContext(EMPTY_VIEW, true)}>
        <ReasoningRow part={{ kind: 'reasoning', messageId: 'a1', text: 'line 1\nline 2', done: false }} />
      </TaskContext.Provider>,
    )
    expect(metrics.scrollTop).toBe(500)

    // Gentle upward scroll of 15px (within 32px): stays at 485 when more reasoning streams in.
    metrics.scrollTop = 485
    fireEvent.scroll(box)
    metrics.scrollHeight = 760
    rendered.rerender(
      <TaskContext.Provider value={makeTaskContext(EMPTY_VIEW, true)}>
        <ReasoningRow part={{ kind: 'reasoning', messageId: 'a1', text: 'line 1\nline 2\nline 3', done: false }} />
      </TaskContext.Provider>,
    )
    expect(metrics.scrollTop).toBe(485)
  })

  it('renders reasoning-only turns without duplicate thinking indicator and keeps manual toggle across completion', () => {
    const seq = { n: 0 }
    const reasoningLive = buildEvents(seq, [
      ['message.user', { messageId: 'u1', text: 'question' }],
      ['task.status', { status: 'running' }],
      ['task.reasoning', { messageId: 'a1', text: 'pondering carefully' }],
    ])
    const rendered = render(mountThread(foldEvents(reasoningLive), true))
    expect(rendered.container.querySelectorAll('[data-process-block]')).toHaveLength(0)
    // Thinking under way is one closed line; its text is not spread out.
    expect(rendered.container.querySelector('button[aria-expanded="false"]')).not.toBeNull()
    expect(rendered.container.querySelector('[data-reasoning-scroll]')).toBeNull()
    expect(rendered.container.textContent).not.toContain('pondering carefully')
    expect(rendered.container.querySelectorAll('[data-thinking-indicator]')).toHaveLength(0)

    // Reasoning ends and answer streams in: still no process block, answer outside.
    const withAnswer = [
      ...reasoningLive,
      ...buildEvents(seq, [
        ['task.reasoning_end', { messageId: 'a1', durationMs: 1100 }],
        ['task.token', { messageId: 'a1', text: 'visible top-level reply' }],
      ]),
    ]
    rendered.rerender(mountThread(foldEvents(withAnswer), true))
    expect(rendered.container.querySelectorAll('[data-process-block]')).toHaveLength(0)
    expect(rendered.container.textContent).toContain('visible top-level reply')

    // User expands the completed reasoning row while still live; finishing must not remount or lose it.
    const reasoningBtn = rendered.container.querySelector<HTMLButtonElement>('button[aria-expanded]')!
    expect(reasoningBtn.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(reasoningBtn)
    expect(reasoningBtn.getAttribute('aria-expanded')).toBe('true')

    rendered.rerender(mountThread(foldEvents(withAnswer), false))
    expect(rendered.container.querySelector<HTMLButtonElement>('button[aria-expanded]')!.getAttribute('aria-expanded')).toBe('true')
  })

  it('clears anchor suppression and cancels pending rAF when viewport deactivates before the frame fires', async () => {
    const cancelRaf = vi.fn()
    vi.stubGlobal('requestAnimationFrame', () => 77)
    vi.stubGlobal('cancelAnimationFrame', cancelRaf)

    const view = foldEvents(liveWorkSequence())
    const rendered = render(mountThread(view, true, { draftKey: 'side-a' }))
    const header = rendered.container.querySelector<HTMLButtonElement>('[data-process-block] button')!

    // Click triggers preserveAnchor (sets suppressRef=true and schedules rAF 77 without running it).
    fireEvent.click(header)

    // Switch to empty centered state (active becomes false) before rAF 77 runs.
    rendered.rerender(mountThread(EMPTY_VIEW, false, { draftKey: 'new', empty: <div>empty</div>, messages: [] }))
    expect(cancelRaf).toHaveBeenCalledWith(77)

    // Switch back to an active chat: scroll-follow and scroll listener must NOT remain suppressed.
    rendered.rerender(mountThread(view, true, { draftKey: 'side-b' }))
    const viewport = rendered.container.querySelector<HTMLDivElement>('[data-thread-viewport]')!
    const metrics = { scrollTop: 0, scrollHeight: 1200, clientHeight: 500 }
    mockScrollMetrics(viewport, metrics)

    metrics.scrollHeight = 1400
    act(() => triggerResize())
    expect(metrics.scrollTop).toBe(900)

    metrics.scrollTop = 200
    fireEvent.scroll(viewport)
    rendered.rerender(mountThread(view, true, { draftKey: 'side-b', messages: [...toThreadMessages(view, true), { id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'new' }], createdAt: new Date(), status: { type: 'complete', reason: 'stop' } } as ThreadMessageLike] }))
    await waitFor(() => expect(rendered.container.querySelector('button[data-scroll-latest]')).not.toBeNull())
  })

  it('compensates prepend scroll anchor before auto-follow runs on tall viewports', () => {
    const view = foldEvents(liveWorkSequence())
    const baseMessages = toThreadMessages(view, true)
    const onOlder = vi.fn()
    const rendered = render(mountThread(view, true, { onOlder, fetchingOlder: false, messages: baseMessages }))
    const viewport = rendered.container.querySelector<HTMLDivElement>('[data-thread-viewport]')!

    // Tall viewport: barely taller than 1 screen so bottom is at 50px (< 80px onOlder trigger).
    const metrics = { scrollTop: 50, scrollHeight: 550, clientHeight: 500 }
    mockScrollMetrics(viewport, metrics)
    act(() => triggerResize())

    // Content grows 20px (still within 32px, following=true) and scroll event fires at scrollTop=50 (< 80).
    metrics.scrollHeight = 570
    fireEvent.scroll(viewport)
    expect(onOlder).toHaveBeenCalledTimes(1)

    // Older messages prepend +600px above: scrollTop must shift by +600 (50 -> 650), not jump to bottom (670).
    metrics.scrollHeight = 1170
    const olderMessage: ThreadMessageLike = {
      id: 'u-older-0',
      role: 'user',
      content: [{ type: 'text', text: 'earlier turn' }],
      createdAt: new Date(Date.UTC(2026, 11, 7, 7, 0, 0)),
      metadata: { custom: { attachments: [], picks: [], reactions: [] } },
    }
    rendered.rerender(mountThread(view, true, { onOlder, fetchingOlder: false, messages: [olderMessage, ...baseMessages] }))
    expect(metrics.scrollTop).toBe(650)
  })

  it('keeps browser CSS scroll anchoring enabled at rest and restores it after anchored toggles', () => {
    const view = foldEvents(liveWorkSequence())
    const rendered = render(mountThread(view, true))
    const viewport = rendered.container.querySelector<HTMLDivElement>('[data-thread-viewport]')!
    expect(viewport.style.overflowAnchor).toBe('')

    // Every measurement of the toggle is taken with the browser's own anchoring off, so the two do not both move the page.
    const during: string[] = []
    const measure = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => {
      during.push(viewport.style.overflowAnchor)
      return new DOMRect(0, 0, 0, 0)
    })
    const header = rendered.container.querySelector<HTMLButtonElement>('[data-process-block] button')!
    fireEvent.click(header)
    measure.mockRestore()
    expect(during.length).toBeGreaterThan(0)
    expect(during.every((value) => value === 'none')).toBe(true)
    expect(viewport.style.overflowAnchor).toBe('')
  })

  it('keeps following scroll after a toggle whose render throws', async () => {
    let preserve: PreserveScrollAnchor | null = null
    function Probe() {
      preserve = useThreadScrollAnchor()
      return <span data-probe />
    }
    const view = foldEvents(liveWorkSequence())
    const rendered = render(mountThread(view, true, { footer: <Probe /> }))
    const viewport = rendered.container.querySelector<HTMLDivElement>('[data-thread-viewport]')!
    const metrics = { scrollTop: 700, scrollHeight: 1200, clientHeight: 500 }
    mockScrollMetrics(viewport, metrics)
    act(() => triggerResize())
    const probe = rendered.container.querySelector<HTMLElement>('[data-probe]')!

    expect(() =>
      preserve!(probe, () => {
        throw new Error('boom')
      }),
    ).toThrow('boom')
    expect(viewport.style.overflowAnchor).toBe('')

    // Scrolling is still listened to: going up stops the follow and offers the way back.
    metrics.scrollTop = 200
    fireEvent.scroll(viewport)
    rendered.rerender(mountThread(view, true, { footer: <Probe />, messages: [...toThreadMessages(view, true), { id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'new' }], createdAt: new Date(), status: { type: 'complete', reason: 'stop' } } as ThreadMessageLike] }))
    await waitFor(() => expect(rendered.container.querySelector('button[data-scroll-latest]')).not.toBeNull())
  })

  it('never counts tool calls in the header of a turn that has a plan, running or finished', () => {
    const toolCount = /\d+\s*步/
    const header = (container: HTMLElement): string => container.querySelector('[data-process-block] button')!.textContent ?? ''
    const planned = liveWorkSequence()
    const rendered = render(mountThread(foldEvents(planned), true))
    expect(header(rendered.container)).not.toMatch(toolCount)

    const finished = foldEvents([
      ...planned,
      { seq: 98, ts: new Date(Date.UTC(2026, 11, 7, 8, 0, 58)).toISOString(), kind: 'plan.updated', payload: { taskId: 't-proc', steps: [{ id: 's1', title: 'step-one', status: 'done' }, { id: 's2', title: 'step-two', status: 'done' }] } },
      { seq: 99, ts: new Date(Date.UTC(2026, 11, 7, 8, 1, 0)).toISOString(), kind: 'task.status', payload: { taskId: 't-proc', status: 'done' } },
    ])
    rendered.rerender(mountThread(finished, false))
    expect(header(rendered.container)).not.toMatch(toolCount)
    expect(rendered.container.querySelector('[data-process-plan-progress]')).toBeNull()
    rendered.unmount()

    // Without a plan the tool calls are the only count there is.
    const unplanned = foldEvents([...planned.filter((event) => event.kind !== 'plan.updated' && event.kind !== 'step.started'), { seq: 99, ts: new Date(Date.UTC(2026, 11, 7, 8, 1, 0)).toISOString(), kind: 'task.status', payload: { taskId: 't-proc', status: 'done' } }])
    const plain = render(mountThread(unplanned, false))
    expect(header(plain.container)).toMatch(toolCount)
  })
})
