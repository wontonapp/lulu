// @vitest-environment jsdom
import { dehydrate, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { dropKept } from '../src/lib/kept'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { ThemeProvider } from '../src/lib/theme'
import { AgentPage } from '../src/features/agents/agent-page'
import { CACHE_MAX_AGE, persister, setCacheOwner, shouldPersist } from '../src/lib/query-cache'
import { UserEvents } from '../src/features/events/live'

// A long, finished conversation: the UI must not walk its 10k events.
const MAIN = 'main-1'
const ROUNDS = 100
const FROM = 9_000
const calls: string[] = []
const bodies: { url: string; body: unknown }[] = []
let stream: ReadableStreamDefaultController<Uint8Array> | null = null
let userStream: ReadableStreamDefaultController<Uint8Array> | null = null
let holdNetwork = false
let empty = false
let mainUnread = false
let zeroMessages = false
let firstUnreadSeq: number | null = null
let mainUnreadCount = 1

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const answer = (index: number): string => `第 ${index} 轮做完了，改了三处。`

function round(index: number): unknown {
  return {
    round: {
      id: `r${index}`,
      status: 'done',
      startedAt: new Date(Date.UTC(2026, 11, 1, 0, index)).toISOString(),
      finishedAt: new Date(Date.UTC(2026, 11, 1, 0, index, 30)).toISOString(),
      summary: { tools: 2, durationMs: 30_000, ok: true },
      refTaskId: null,
      sentToMain: false,
    },
    user: { text: `第 ${index} 轮的话`, attachments: [], createdAt: new Date(Date.UTC(2026, 11, 1, 0, index)).toISOString() },
    bubbles: [{ id: `b${index}`, roundId: `r${index}`, type: 'text', text: answer(index), createdAt: new Date(Date.UTC(2026, 11, 1, 0, index, 30)).toISOString() }],
  }
}

function stub(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
  calls.push(`${init?.method ?? 'GET'} ${url}`)
  if (typeof init?.body === 'string') bodies.push({ url, body: JSON.parse(init.body) })
  if (url.endsWith(`/api/tasks/${MAIN}/read`)) {
    mainUnread = false
    mainUnreadCount = 0
    return Promise.resolve(json({}))
  }
  if (holdNetwork && url.includes('/api/tasks') && !url.includes('/events?')) return new Promise(() => undefined)
  if (url.includes('/api/tasks') && url.includes('/history?limit')) {
    if (empty) return Promise.resolve(json({ liveFrom: 0, lastSeq: 0, nextBefore: null, rounds: [] }))
    const beforeRaw = new URL(url, 'http://x').searchParams.get('before')
    const newest = beforeRaw === null ? ROUNDS : Number(beforeRaw) - 1
    const oldest = Math.max(1, newest - 29)
    return Promise.resolve(json({ liveFrom: FROM, lastSeq: FROM, nextBefore: oldest > 1 ? oldest + 1 : null, rounds: Array.from({ length: newest - oldest + 1 }, (_, at) => round(oldest + at)) }))
  }
  if (url.endsWith('/api/agent')) return Promise.resolve(json({ agent: { mainChatId: MAIN, name: '三花', state: 'idle', pet: { id: 'p1', name: '三花', portrait: '/p.png', portraitSmall: '/p.png' }, activePetId: 'p1', unread: mainUnread }, chats: [], tasks: [] }))
  if (url.includes('/api/events')) {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        userStream = controller
        controller.enqueue(new TextEncoder().encode(': ready\n\n'))
        init?.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')))
      },
    })
    return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
  }
  if (url.includes('/api/tasks/') && url.includes('/events?')) {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        stream = controller
        controller.enqueue(new TextEncoder().encode(': ready\n\n'))
        init?.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')))
      },
    })
    return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
  }
  if (/\/api\/tasks\/main-1(\?|$)/.test(url)) {
    const messages = zeroMessages ? [] : Array.from({ length: ROUNDS }, (_, index) => ({ id: `r${index + 1}`, role: 'user', text: `第 ${index + 1} 轮的话`, attachments: [], createdAt: new Date(Date.UTC(2026, 11, 1, 0, index + 1)).toISOString(), seq: index * 2 + 1 }))
    return Promise.resolve(json({ task: { id: MAIN, kind: 'main', status: 'done', createdAt: new Date(Date.UTC(2026, 11, 1)).toISOString(), updatedAt: new Date(Date.UTC(2026, 11, 2)).toISOString(), finishedAt: new Date(Date.UTC(2026, 11, 2)).toISOString() }, canEdit: true, messages, unread: mainUnread ? (firstUnreadSeq === null ? mainUnreadCount : 3) : 0, firstUnreadSeq, liveFrom: FROM, lastSeq: zeroMessages ? 1 : FROM }))
  }
  if (url.endsWith('/api/agent/activity')) return Promise.resolve(json({ roundId: null, state: 'idle', steps: [], tasks: [], batch: null, quota: null, updatedAt: new Date().toISOString() }))
  if (url.endsWith('/api/mint/pets')) return Promise.resolve(json({ pets: [{ id: 'p1', name: '三花', portrait: '/p.png', clips: [] }] }))
  if (url.endsWith('/api/notifications?limit=50')) return Promise.resolve(json({ unread: 0, notifications: [] }))
  if (url.includes('/api/memories')) return Promise.resolve(json({ enabled: true, memories: [] }))
  if (url.endsWith('/api/tasks') || url.includes('/api/tasks?')) return Promise.resolve(json({ tasks: [] }))
  if (url.endsWith('/api/projects')) return Promise.resolve(json({ projects: [] }))
  if (url.endsWith('/api/contacts')) return Promise.resolve(json({ contacts: [], requests: [], groups: [] }))
  if (url.endsWith('/api/dms')) return Promise.resolve(json({ dms: [] }))
  if (url.includes('/api/groups')) return Promise.resolve(json({ groups: [] }))
  if (url.endsWith('/api/auth/me?optional=1')) return Promise.resolve(json({ user: { id: 'u1', username: 'u1', role: 'member', displayName: 'u1' } }))
  if (url.endsWith('/healthz')) return Promise.resolve(json({ draining: false }))
  return Promise.resolve(json({}))
}

function frame(seq: number, kind: string, payload: Record<string, unknown>): void {
  stream?.enqueue(new TextEncoder().encode(`id: ${seq}\ndata: ${JSON.stringify({ seq, ts: new Date().toISOString(), kind, payload })}\n\n`))
}

function userEvent(kind: string, payload: Record<string, unknown>): void {
  userStream?.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ seq: 1, kind, payload })}\n\n`))
}

function named(event: string, data = '{}'): void {
  stream?.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${data}\n\n`))
}

beforeEach(() => {
  setCacheOwner('u1')
  calls.length = 0
  bodies.length = 0
  stream = null
  userStream = null
  holdNetwork = false
  empty = false
  mainUnread = false
  zeroMessages = false
  firstUnreadSeq = null
  mainUnreadCount = 1
  vi.stubGlobal('fetch', vi.fn(stub))
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver
  Element.prototype.scrollTo = () => undefined
  globalThis.IntersectionObserver = class {
    root = null
    rootMargin = ''
    thresholds = []
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
    takeRecords(): [] { return [] }
  } as unknown as typeof IntersectionObserver
})

afterEach(() => {
  // Every test is a fresh sign-in: nothing a stream received before may carry over.
  dropKept()
  cleanup()
  vi.unstubAllGlobals()
})

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <TooltipProvider>
          <MemoryRouter initialEntries={['/']}>
            <UserEvents>
              <Routes>
                <Route path="/" element={<AgentPage />} />
                <Route path="/welcome" element={<div>欢迎</div>} />
              </Routes>
            </UserEvents>
          </MemoryRouter>
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  )
  return { ...view, client }
}

function mountCached({ age = 60_000, mobile = false, deliverable = false }: { age?: number; mobile?: boolean; deliverable?: boolean } = {}) {
  window.matchMedia = ((query: string) => ({ matches: mobile && query.includes('max-width: 767px'), media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  const client = new QueryClient()
  const cache = new QueryClient()
  cache.setQueryData(['agent-overview'], {
    agent: { mainChatId: MAIN, name: '三花', persona: '', activePetId: 'p1', pet: { id: 'p1', name: '三花', portrait: '/p.png', portraitSmall: '/p.png' }, state: 'idle', tool: null, reaction: null, unread: false },
    chats: [],
    tasks: [],
    chatCount: 200,
    taskCount: 0,
  })
  cache.setQueryData(['round-history', MAIN], {
    pages: [
      {
        liveFrom: FROM,
        lastSeq: FROM,
        nextBefore: null,
        rounds: [
          {
            id: 'r9',
            at: new Date(Date.UTC(2026, 11, 1, 0, 9)).toISOString(),
            finishedAt: new Date(Date.UTC(2026, 11, 1, 0, 9, 30)).toISOString(),
            status: 'done',
            category: null,
            process: null,
            tasks: [],
            user: { text: '缓存里的话', attachments: [], at: new Date(Date.UTC(2026, 11, 1, 0, 9)).toISOString() },
            bubbles: [{ kind: 'text', id: 'b9', text: '缓存里的回答' }, ...(deliverable ? [{ kind: 'deliverable' as const, id: 'b10', deliverable: { id: 'd1', name: 'index.html', path: 'public/index.html', size: 1, mime: 'text/html' } }] : [])],
          },
        ],
      },
    ],
    pageParams: [undefined],
  })
  const stored = dehydrate(cache)
  const past = Date.now() - age
  for (const query of stored.queries) query.state.dataUpdatedAt = past
  const persister = {
    persistClient: async () => undefined,
    removeClient: async () => undefined,
    restoreClient: async () => ({ timestamp: past, buster: '', clientState: stored }),
  }
  return render(
    <PersistQueryClientProvider client={client} persistOptions={{ persister: persister as never, maxAge: CACHE_MAX_AGE, dehydrateOptions: { shouldDehydrateQuery: shouldPersist } }}>
      <ThemeProvider>
        <TooltipProvider>
          <MemoryRouter initialEntries={['/']}>
            <UserEvents>
              <Routes>
                <Route path="/" element={<AgentPage />} />
                <Route path="/welcome" element={<div>欢迎</div>} />
              </Routes>
            </UserEvents>
          </MemoryRouter>
        </TooltipProvider>
      </ThemeProvider>
    </PersistQueryClientProvider>,
  )
}

describe('a card-only unread', () => {
  it('confirms again when a new card arrives through the stream, even at the same seq', async () => {
    mainUnread = true
    const { client } = mount()
    await waitFor(() => expect(calls).toContain(`POST /api/tasks/${MAIN}/read`))
    await waitFor(() => expect(client.getQueryData<{ unread: number }>(['task', MAIN])?.unread).toBe(0))
    await waitFor(() => expect(userStream).not.toBeNull())
    bodies.length = 0
    mainUnread = true
    mainUnreadCount = 1
    await act(async () => userEvent('task', { taskId: MAIN }))
    await waitFor(() => expect(bodies.filter((one) => one.url.endsWith(`/api/tasks/${MAIN}/read`))).toHaveLength(1))
    expect(bodies.find((one) => one.url.endsWith(`/api/tasks/${MAIN}/read`))?.body).toEqual({ seq: 199 })
    await waitFor(() => expect(mainUnread).toBe(false))
  })

  it('waits in a hidden tab and confirms when it becomes visible', async () => {
    mainUnread = true
    const original = document.visibilityState
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    try {
      mount()
      await waitFor(() => expect(calls.some((call) => call.includes('/history?'))).toBe(true))
      const { promise, resolve } = Promise.withResolvers<void>()
      setTimeout(resolve, 300)
      await act(() => promise)
      expect(calls).not.toContain(`POST /api/tasks/${MAIN}/read`)
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
      await waitFor(() => expect(calls).toContain(`POST /api/tasks/${MAIN}/read`))
    } finally {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => original })
    }
  })

  it('clears an empty main chat with seq 0', async () => {
    mainUnread = true
    zeroMessages = true
    mount()
    await waitFor(() => expect(bodies.find((one) => one.url.endsWith(`/api/tasks/${MAIN}/read`))?.body).toEqual({ seq: 0 }))
  })

  it('waits for the messages to be seen when ordinary unread exists', async () => {
    mainUnread = true
    firstUnreadSeq = 9_001
    mount()
    await waitFor(() => expect(calls.some((call) => call.includes('/history?'))).toBe(true))
    const { promise, resolve } = Promise.withResolvers<void>()
    setTimeout(resolve, 300)
    await act(() => promise)
    expect(calls).not.toContain(`POST /api/tasks/${MAIN}/read`)
  })
})

describe('opening a long conversation', () => {
  it('paints the saved screen before the network answers', async () => {
    holdNetwork = true
    mountCached()
    await waitFor(() => expect(document.body.textContent).toContain('缓存里的话'))
    expect(document.body.textContent).toContain('缓存里的回答')
    // The conversation came from IndexedDB; the refetch is still open.
    expect(calls.some((call) => call.includes('/history?limit'))).toBe(true)
    expect(document.querySelectorAll('section[data-round]').length).toBeGreaterThan(0)
  })

  for (const mobile of [false, true]) {
    it(`sends nothing but /me before the snapshot is verified (${mobile ? 'phone' : 'desktop'})`, async () => {
      setCacheOwner('u1', false)
      holdNetwork = true
      mountCached({ age: 60_000, mobile })
      await waitFor(() => expect(document.body.textContent).toContain('缓存里的话'))
      const business = calls.filter((call) => !call.includes('/api/auth/me'))
      expect(business).toEqual([])
      persister.verify()
      await waitFor(() => expect(calls.some((call) => call.includes('/history?'))).toBe(true))
      await waitFor(() => expect(calls.some((call) => call.includes('/events?'))).toBe(true))
    })
  }

  it('starts at liveFrom instead of walking the event log', async () => {
    mount()
    await waitFor(() => expect(document.body.textContent).toContain(answer(100)))
    await waitFor(() => expect(stream).not.toBeNull())

    const taskCalls = calls.filter((call) => call.includes(`/api/tasks/${MAIN}`) && !call.includes('/events?'))
    // detail + history + warm; the view is read-only, so no peek round trip.
    expect(taskCalls).toHaveLength(3)
    expect(calls.some((call) => call.includes('?peek=1'))).toBe(false)
    expect(calls.some((call) => call.includes('/events/history'))).toBe(false)
    const sse = calls.find((call) => call.includes('/events?'))
    expect(sse).toContain(`after=${FROM - 1}`)
  })

  it('re-aligns the durable history on a first boot', async () => {
    mount()
    await waitFor(() => expect(stream).not.toBeNull())
    const before = calls.filter((call) => call.includes('/history')).length
    named('boot')
    await waitFor(() => expect(calls.filter((call) => call.includes('/history')).length).toBeGreaterThan(before))
  })

  it('never turns a finished round back into running', async () => {
    mount()
    await waitFor(() => expect(document.body.textContent).toContain(answer(100)))
    await waitFor(() => expect(stream).not.toBeNull())

    act(() => {
      frame(9_001, 'round.started', { taskId: MAIN, roundId: 'live' })
      frame(9_002, 'message.user', { taskId: MAIN, roundId: 'live', messageId: 'live', text: '再做一版' })
      frame(9_003, 'task.token', { taskId: MAIN, roundId: 'live', messageId: 'live-reply', text: '正在做' })
      frame(9_004, 'tool.call', { taskId: MAIN, roundId: 'live', callId: 'c1', name: 'file_edit', args: { path: 'index.html' } })
    })

    await waitFor(() => expect(document.body.textContent).toContain('再做一版'))
    const finished = document.querySelector('section[data-round="r100"]')
    expect(finished).not.toBeNull()
    await waitFor(() => expect(finished?.textContent).toContain(answer(100)))
    expect(finished?.querySelector('[role="status"]')).toBeNull()

    // Only the live round may show the waiting bubble.
    const thinking = document.querySelectorAll('section[data-round] [role="status"]')
    expect(thinking.length).toBeLessThanOrEqual(1)
    expect(thinking[0]?.closest('section[data-round]')?.getAttribute('data-round')).toBe('live')
  })

  it('keeps every token of the running round', async () => {
    mount()
    await waitFor(() => expect(stream).not.toBeNull())

    act(() => {
      frame(9_001, 'round.started', { taskId: MAIN, roundId: 'live' })
      frame(9_002, 'message.user', { taskId: MAIN, roundId: 'live', messageId: 'live', text: '再来' })
      const words = Array.from({ length: 60 }, (_, index) => `字${index} `)
      words.forEach((text, index) => frame(9_003 + index, 'task.token', { taskId: MAIN, roundId: 'live', messageId: 'live-reply', text }))
      frame(9_063, 'round.finished', { taskId: MAIN, roundId: 'live', tools: 0, durationMs: 10, ok: true })
    })

    const text = Array.from({ length: 60 }, (_, index) => `字${index} `).join('')
    await waitFor(() => expect(document.body.textContent).toContain(text.trim()))
  })
})

it('puts an empty-chat opener into the composer instead of sending it', async () => {
  empty = true
  mount()
  const opener = await screen.findByRole('button', { name: '把“明天上午十点开会”改得更委婉' })
  opener.click()
  await waitFor(() => expect((screen.getByPlaceholderText('说点什么') as HTMLTextAreaElement).value).toBe('把“明天上午十点开会”改得更委婉'))
})

it('does not merge a cached deliverable back after the live stream removed it', async () => {
  holdNetwork = true
  mountCached({ deliverable: true })
  await waitFor(() => expect(document.body.textContent).toContain('index.html'))
  await waitFor(() => expect(stream).not.toBeNull())
  frame(FROM + 1, 'message.bubble.removed', { taskId: MAIN, roundId: 'r9', messageId: 'b10' })
  await waitFor(() => expect(document.body.textContent).not.toContain('index.html'))
})
