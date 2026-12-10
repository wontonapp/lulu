// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { ThemeProvider } from '../src/lib/theme'
import { AgentPage } from '../src/features/agents/agent-page'
import { WorkspacePage } from '../src/pages/workspace'
import { setCacheOwner } from '../src/lib/query-cache'

const SIDE = 'side-1'
const MAIN = 'main-1'
let sse: ReadableStreamDefaultController<Uint8Array>
const calls: string[] = []
let lastClientId = ''
let memoryOff = false
let readPosted: PromiseWithResolvers<void>

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function stub(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
  calls.push(`${init?.method ?? 'GET'} ${url}`)
  if (url.endsWith(`/api/tasks/${SIDE}`) && init?.method === 'PATCH') {
    const body: unknown = JSON.parse(String(init.body))
    memoryOff = typeof body === 'object' && body !== null && 'memoryOff' in body && body.memoryOff === true
    return Promise.resolve(json({ task: { id: SIDE, status: 'done', mine: true, memoryOff } }))
  }
  if (url.endsWith('/api/tasks') || url.includes('/api/tasks?')) return Promise.resolve(json({ tasks: [{ id: SIDE, kind: 'side', title: '临时会话 1', status: 'done', mine: true, memoryOff, createdAt: new Date().toISOString() }] }))
  if (url.endsWith('/api/projects')) return Promise.resolve(json({ projects: [] }))
  if (url.endsWith('/api/contacts')) return Promise.resolve(json({ contacts: [], requests: [], groups: [] }))
  if (url.endsWith('/api/dms')) return Promise.resolve(json({ dms: [] }))
  if (url.includes('/api/groups')) return Promise.resolve(json({ groups: [] }))
  if (url.endsWith('/api/auth/me?optional=1')) return Promise.resolve(json({ user: { id: 'u1', username: 'u1', role: 'member', displayName: 'u1' } }))
  if (url.endsWith('/api/agent')) {
    return Promise.resolve(json({ agent: { mainChatId: MAIN, name: '三花', state: 'idle', pet: { id: 'p1', name: '三花', portrait: '/p.png', portraitSmall: '/p.png' }, activePetId: 'p1', unread: 0 }, chats: [], tasks: [] }))
  }
  if (url.endsWith('/api/agent/activity')) return Promise.resolve(json({ roundId: null, steps: [], tasks: [], batch: null, quota: null, updatedAt: new Date().toISOString() }))
  if (url.endsWith('/api/mint/pets')) return Promise.resolve(json({ pets: [{ id: 'p1', name: '三花', portrait: '/p.png', clips: [] }] }))
  if (url.endsWith('/api/profile')) return Promise.resolve(json({ profile: {} }))
  if (url.endsWith('/api/notifications?limit=50')) return Promise.resolve(json({ unread: 0, notifications: [] }))
  if (url.includes('/api/tasks/') && url.includes('/events/history')) return Promise.resolve(json({ events: [], lastSeq: 0 }))
  if (url.includes('/api/tasks/') && url.includes('/events?')) {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        sse = controller
        controller.enqueue(new TextEncoder().encode(': ready\n\n'))
      },
    })
    return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
  }
  if (url.includes('/api/tasks/') && !url.includes('/events') && init?.method !== 'POST') return Promise.resolve(json({ task: { id: url.split('/').at(-1)?.split('?')[0], status: 'done', mine: true, memoryOff }, canEdit: true, messages: [], liveFrom: 0, lastSeq: 0 }))
  if (url.endsWith('/healthz')) return Promise.resolve(json({ draining: false }))
  if (url.includes('/messages') && init?.method === 'POST') {
        lastClientId = String((JSON.parse(String(init.body)) as { clientId?: string }).clientId ?? '')
    return Promise.resolve(json({ queued: false, messageId: 'm1' }, 202))
  }
  if (url.endsWith('/api/agent/chats') && init?.method === 'POST') return Promise.resolve(json({ chat: { id: 'new-1' } }, 201))
  if (url.endsWith(`/api/tasks/${SIDE}`)) return Promise.resolve(json({ task: { id: SIDE, status: 'done' }, canEdit: true, messages: [], liveFrom: 0, lastSeq: 0 }))
  return Promise.resolve(json({}))
}

function frame(seq: number, kind: string, payload: Record<string, unknown>): void {
  sse.enqueue(new TextEncoder().encode(`id: ${seq}\ndata: ${JSON.stringify({ seq, ts: new Date().toISOString(), kind, payload })}\n\n`))
}

beforeEach(() => {
  setCacheOwner('u1')
  calls.length = 0
  memoryOff = false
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
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function mount(path = `/side/${SIDE}`) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <TooltipProvider>
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route path="/side/new" element={<WorkspacePage />} />
              <Route path="/side/:taskId" element={<WorkspacePage />} />
              <Route path="/" element={<div>主对话</div>} />
            </Routes>
          </MemoryRouter>
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

function stubUnreadSide() {
  readPosted = Promise.withResolvers<void>()
  const rows = Array.from({ length: 26 }, (_, index) => ({ id: `m${index + 1}`, seq: index + 1, role: 'assistant' as const, roundId: 'r9', text: `第 ${index + 1} 条`, attachments: [], reactions: [], dynamic: { custom: { seq: index + 1 } }, createdAt: new Date(Date.now() + index).toISOString() }))
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
    calls.push(`${init?.method ?? 'GET'} ${url}`)
    if (url.endsWith(`/api/tasks/${SIDE}/read`) && init?.method === 'POST') {
      readPosted.resolve()
      return Promise.resolve(json({ readSeq: Number((JSON.parse(String(init.body)) as { seq?: number }).seq) }))
    }
    if (url.endsWith(`/api/tasks/${SIDE}`)) return Promise.resolve(json({ task: { id: SIDE, kind: 'side', status: 'done' }, canEdit: true, messages: rows, unread: 3, firstUnreadId: 'm24', firstUnreadSeq: 24, liveFrom: 999, lastSeq: 214 }))
    return stub(input, init)
  }))
  globalThis.IntersectionObserver = class {
    constructor(readonly callback: IntersectionObserverCallback) {}
    observe(target: Element): void {
      if ((target as HTMLElement).dataset.seq === '26') queueMicrotask(() => this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver))
    }
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof IntersectionObserver
}

describe('side chat read mark', () => {
  it('reports the last visible message seq, never the event stream seq', async () => {
    window.matchMedia = ((query: string) => ({ matches: query.includes('max-width: 767px'), media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
    stubUnreadSide()
    mount()
    await readPosted.promise
    const read = vi.mocked(fetch).mock.calls.filter(([input]) => String(input).endsWith(`/api/tasks/${SIDE}/read`))
    expect(JSON.parse(String(read[0]![1]?.body))).toEqual({ seq: 26 })
    const posted = calls.filter((call) => call === `POST /api/tasks/${SIDE}/read`)
    await new Promise((done) => setTimeout(done, 1200))
    expect(calls.filter((call) => call === `POST /api/tasks/${SIDE}/read`)).toHaveLength(posted.length)
  })

  it('waits while the rail is open, sends after leaving, and a quick return cancels it', async () => {
    window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
    stubUnreadSide()
    const first = mount()
    await waitFor(() => expect(document.querySelectorAll('[data-seq]')).toHaveLength(26))
    await new Promise((done) => setTimeout(done, 500))
    expect(calls.filter((call) => call === `POST /api/tasks/${SIDE}/read`)).toHaveLength(0)

    first.unmount()
    await new Promise((done) => setTimeout(done, 1_200))
    expect(calls.filter((call) => call === `POST /api/tasks/${SIDE}/read`)).toHaveLength(1)

    calls.length = 0
    const second = mount()
    await waitFor(() => expect(document.querySelector('textarea')).not.toBeNull())
    await new Promise((done) => setTimeout(done, 500))
    second.unmount()
    await new Promise((done) => setTimeout(done, 300))
    mount()
    await waitFor(() => expect(document.querySelector('textarea')).not.toBeNull())
    await new Promise((done) => setTimeout(done, 1_200))
    expect(calls.filter((call) => call === `POST /api/tasks/${SIDE}/read`)).toHaveLength(0)
  })
})

function mountAgent() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider><TooltipProvider><MemoryRouter initialEntries={['/']}><Routes><Route path="/" element={<AgentPage />} /></Routes></MemoryRouter></TooltipProvider></ThemeProvider>
    </QueryClientProvider>,
  )
}

describe('main chat read mark', () => {
  it('reports a seen seq immediately on a phone without leaving the route', async () => {
    window.matchMedia = ((query: string) => ({ matches: query.includes('max-width: 767px'), media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
    globalThis.IntersectionObserver = class {
      constructor(readonly callback: IntersectionObserverCallback) {}
      observe(target: Element): void {
        if ((target as HTMLElement).dataset.seq === '9') queueMicrotask(() => this.callback([{ target, isIntersecting: true } as unknown as IntersectionObserverEntry], this as unknown as IntersectionObserver))
      }
      unobserve(): void {}
      disconnect(): void {}
    } as unknown as typeof IntersectionObserver
    const messages = Array.from({ length: 9 }, (_, index) => ({ id: `m${index + 1}`, seq: index + 1, role: 'assistant' as const, roundId: 'r9', text: `第 ${index + 1} 条`, attachments: [], reactions: [], dynamic: { custom: { seq: index + 1 } }, createdAt: new Date(Date.now() + index).toISOString() }))
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
      calls.push(`${init?.method ?? 'GET'} ${url}`)
      if (url.includes(`/api/tasks/${MAIN}/history`)) return Promise.resolve(json({ rounds: [{ round: { id: 'r9', status: 'done', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), summary: null }, bubbles: [{ id: 'b9', roundId: 'r9', type: 'text', text: '答九' }], user: { id: 'u9', text: '问九', seq: 9, createdAt: new Date().toISOString() } }], liveFrom: 999, nextBefore: null }))
      if (url.endsWith(`/api/tasks/${MAIN}/read`) && init?.method === 'POST') return Promise.resolve(json({ readSeq: Number((JSON.parse(String(init.body)) as { seq?: number }).seq) }))
      if (url.endsWith(`/api/tasks/${MAIN}`)) return Promise.resolve(json({ task: { id: MAIN, kind: 'main', status: 'done' }, canEdit: true, messages, bubbles: [], unread: 1, firstUnreadId: 'm9', firstUnreadSeq: 9, firstUnreadRoundId: 'r9', liveFrom: 999, lastSeq: 700 }))
      return stub(input, init)
    }))
    mountAgent()
    await waitFor(() => expect(calls.some((call) => call === `POST /api/tasks/${MAIN}/read`)).toBe(true))
    const read = vi.mocked(fetch).mock.calls.find(([input, init]) => String(input).endsWith(`/api/tasks/${MAIN}/read`) && init?.method === 'POST')
    expect(JSON.parse(String(read![1]?.body))).toEqual({ seq: 9 })
  })
})

describe('a new side chat', () => {
  it('types before the API answers into the new chat, never the old one', async () => {
    mount('/side/new')
    const composer = document.querySelector('textarea') as HTMLTextAreaElement
    fireEvent.change(composer, { target: { value: '做一个小网页' } })
    fireEvent.click(screen.getByLabelText('发送'))
    await waitFor(() => expect(calls).toContain('POST /api/tasks/new-1/messages'))
    expect(calls.filter((call) => call.endsWith('/messages'))).toHaveLength(1)
    await waitFor(() => expect(calls.some((call) => call.includes('/api/tasks/new-1/events'))).toBe(true))
  })

  it('sends to the side task and shows the message, process and deliverable as events arrive', async () => {
    mount()
    // An untouched side chat is not "已完成" yet.
    await waitFor(() => expect(screen.getByText('临时会话 1')).toBeTruthy())
    expect(screen.queryByText('已完成')).toBeNull()

    await waitFor(() => expect(document.querySelector('textarea')).not.toBeNull())
    const composer = document.querySelector('textarea') as HTMLTextAreaElement
    fireEvent.change(composer, { target: { value: '做一个小网页' } })
    fireEvent.click(screen.getByLabelText('发送'))

    await waitFor(() => expect(calls).toContain(`POST /api/tasks/${SIDE}/messages`))
    expect(calls).not.toContain(`POST /api/tasks/${MAIN}/messages`)

    await act(async () => {
      frame(1, 'round.started', { taskId: SIDE, roundId: 'r1' })
      frame(2, 'message.user', { taskId: SIDE, messageId: 'm1', clientId: lastClientId, text: '做一个小网页' })
      frame(3, 'task.status', { taskId: SIDE, status: 'running' })
      frame(4, 'tool.call', { taskId: SIDE, callId: 'c1', name: 'file_write', args: { path: 'public/index.html' } })
      frame(5, 'tool.result', { taskId: SIDE, callId: 'c1', ok: true, result: 'ok' })
      frame(6, 'deliverable.created', { taskId: SIDE, deliverableId: 'd1', name: 'index.html', path: 'public/index.html', size: 12, mime: 'text/html' })
      frame(7, 'task.status', { taskId: SIDE, status: 'done' })
    })

        await waitFor(() => {
      expect(screen.getByText('做一个小网页')).toBeTruthy()
      expect(screen.getByText(/过程/)).toBeTruthy()
      expect(screen.getByText('index.html')).toBeTruthy()
      expect(screen.getByText('已完成')).toBeTruthy()
    })
  })

  it('asks before deleting a side chat from its menu', async () => {
    mount()
    await waitFor(() => expect(screen.getByText('临时会话 1')).toBeTruthy())
    fireEvent.keyDown(screen.getByLabelText('更多'), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitem', { name: /删除/ }))
    expect(await screen.findByRole('alertdialog')).toBeTruthy()
  })

  it('turns memory off from the menu and back on from the header icon', async () => {
    mount()
    await waitFor(() => expect(screen.getByText('临时会话 1')).toBeTruthy())
    fireEvent.keyDown(screen.getByLabelText('更多'), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitem', { name: /不用记忆/ }))
    await waitFor(() => expect(calls).toContain(`PATCH /api/tasks/${SIDE}`))
    expect(memoryOff).toBe(true)
    await waitFor(() => expect(screen.getByLabelText('记忆已关，点一下恢复记忆')).toBeTruthy())

    cleanup()
    mount()
    await waitFor(() => expect(screen.getByText('临时会话 1')).toBeTruthy())
    expect(screen.queryByLabelText('记忆已关，点一下恢复记忆')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('记忆已关，点一下恢复记忆'))
    await waitFor(() => expect(calls.filter((call) => call === `PATCH /api/tasks/${SIDE}`)).toHaveLength(2))
    expect(memoryOff).toBe(false)
    await waitFor(() => expect(screen.queryByLabelText('记忆已关，点一下恢复记忆')).toBeNull())
  })
})
