// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { ThemeProvider } from '../src/lib/theme'
import { AgentPage } from '../src/features/agents/agent-page'
import { WorkspacePage } from '../src/pages/workspace'
import { setCacheOwner } from '../src/lib/query-cache'

const TASK = 'task-1'
const calls: string[] = []
let status = 'running'
let updatedAt = Date.now()
let history: string[] = []
let stream: ReadableStreamDefaultController<Uint8Array> | null = null

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function event(seq: number, kind: string, payload: Record<string, unknown>): string {
  return JSON.stringify({ seq, ts: new Date(updatedAt - 1_000).toISOString(), kind, payload })
}

function stub(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
  calls.push(`${init?.method ?? 'GET'} ${url}`)
  if (url.endsWith('/api/tasks') || url.includes('/api/tasks?')) return Promise.resolve(json({ tasks: [{ id: TASK, kind: 'task', title: '做网页', status, createdAt: new Date(updatedAt - 60_000).toISOString(), updatedAt: new Date(updatedAt).toISOString() }] }))
  if (url.endsWith('/api/projects')) return Promise.resolve(json({ projects: [] }))
  if (url.endsWith('/api/contacts')) return Promise.resolve(json({ contacts: [], requests: [], groups: [] }))
  if (url.endsWith('/api/dms')) return Promise.resolve(json({ dms: [] }))
  if (url.includes('/api/groups')) return Promise.resolve(json({ groups: [] }))
  if (url.endsWith('/api/auth/me?optional=1')) return Promise.resolve(json({ user: { id: 'u1', username: 'u1', role: 'member', displayName: 'u1' } }))
  if (url.endsWith('/api/agent')) {
    return Promise.resolve(json({ agent: { mainChatId: 'main-1', name: '三花', state: 'idle', pet: { id: 'p1', name: '三花', portrait: '/p.png', portraitSmall: '/p.png' }, activePetId: 'p1', unread: 0 }, chats: [], tasks: [] }))
  }
  if (url.endsWith('/api/agent/activity')) {
    const steps = status === 'running' ? [{ id: 's1', title: '在写 index.html', status: 'running', kind: 'file-write', target: { kind: 'file', name: 'index.html' }, durationMs: null, error: null }] : []
    return Promise.resolve(json({ roundId: 'r1', state: status === 'running' ? 'working' : 'idle', steps, tasks: [], batch: null, quota: null, updatedAt: new Date().toISOString() }))
  }
  if (url.endsWith('/api/mint/pets')) return Promise.resolve(json({ pets: [{ id: 'p1', name: '三花', portrait: '/p.png', clips: [] }] }))
  if (url.endsWith('/api/profile')) return Promise.resolve(json({ profile: {} }))
  if (url.endsWith('/api/notifications?limit=50')) return Promise.resolve(json({ unread: 0, notifications: [] }))
  if (url.includes('/api/memories')) return Promise.resolve(json({ enabled: true, memories: [] }))
  if (url.includes('/api/tasks/') && url.includes('/history?limit')) return Promise.resolve(json({ rounds: [], liveFrom: 0, lastSeq: 0, nextBefore: null }))
  if (url.includes('/api/tasks/') && url.includes('/events/history')) return Promise.resolve(json({ events: history.map((row) => JSON.parse(row)), lastSeq: history.length }))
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
  if (url.endsWith('/healthz')) return Promise.resolve(json({ draining: false }))
  if (/\/api\/tasks\/(task-1|main-1)(\?|$)/.test(url) && !url.includes('/events')) return Promise.resolve(json({ task: { id: url.split('/').at(-1)?.split('?')[0], status, createdAt: new Date(updatedAt - 60_000).toISOString(), updatedAt: new Date(updatedAt).toISOString(), finishedAt: status === 'done' ? new Date(updatedAt).toISOString() : null }, canEdit: true, messages: [], liveFrom: 0, lastSeq: 0 }))
  return Promise.resolve(json({}))
}

function frame(seq: number, kind: string, payload: Record<string, unknown>): void {
  stream?.enqueue(new TextEncoder().encode(`id: ${seq}\ndata: ${JSON.stringify({ seq, ts: new Date().toISOString(), kind, payload })}\n\n`))
}

function finish(): void {
  status = 'done'
  updatedAt = Date.now() + 1_000
  history = [...history, event(history.length + 1, 'task.status', { taskId: TASK, status: 'done' })]
}

const runningEvents = (): string[] => [
  event(1, 'round.started', { taskId: TASK, roundId: 'r1' }),
  event(2, 'message.user', { taskId: TASK, messageId: 'm1', text: '做个网页' }),
  event(3, 'task.status', { taskId: TASK, status: 'running' }),
  event(4, 'tool.call', { taskId: TASK, callId: 'c1', name: 'file_write', args: { path: 'public/index.html' } }),
]

beforeEach(() => {
  setCacheOwner('u1')
  calls.length = 0
  status = 'running'
  updatedAt = Date.now()
  history = runningEvents()
  stream = null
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
  cleanup()
  vi.unstubAllGlobals()
})

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <TooltipProvider>
          <MemoryRouter initialEntries={[`/t/${TASK}`]}>
            <Routes>
              <Route path="/t/:taskId" element={<WorkspacePage />} />
              <Route path="/" element={<div>主对话</div>} />
            </Routes>
          </MemoryRouter>
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

function mountMain() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <TooltipProvider>
          <MemoryRouter initialEntries={['/']}>
            <Routes>
              <Route path="/" element={<AgentPage />} />
              <Route path="/welcome" element={<div>欢迎</div>} />
            </Routes>
          </MemoryRouter>
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

const stopShown = (): boolean => screen.queryByRole('button', { name: '停止' }) !== null
const busyShown = (): boolean => document.querySelector('[data-busy="1"]') !== null

describe('live status follows the task row, not the stream', () => {
  it('clears the activity when the task ends while the stream is down', async () => {
    mount()
    await new Promise((r) => setTimeout(r, 1500))
    console.log('BODY', document.body.textContent?.includes('停止'), document.body.innerHTML.includes('停止'), document.body.textContent?.slice(-200))
    console.log('CALLS', calls.join(' | '))
    await waitFor(() => expect(stopShown()).toBe(true))
    expect(busyShown()).toBe(true)
    await waitFor(() => expect(screen.getByText(/在(写|看) index\.html/)).toBeTruthy())

    // The connection dies and the task ends before it comes back.
    act(() => stream?.error(new DOMException('aborted', 'AbortError')))
    finish()

    // The refetch after the aborted stream can be slow on a loaded runner.
    await waitFor(() => expect(stopShown()).toBe(false), { timeout: 3_000 })
    expect(busyShown()).toBe(false)
    expect(screen.queryByText(/在(写|看) index\.html/)).toBeNull()
    await waitFor(() => expect(screen.getByText('已完成')).toBeTruthy())
  })

  it('refetches the row when the tab becomes visible again', async () => {
    mount()
    await waitFor(() => expect(stopShown()).toBe(true))

    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    finish()
    act(() => document.dispatchEvent(new Event('visibilitychange')))

    await waitFor(() => expect(screen.getByText('已完成')).toBeTruthy())
    expect(stopShown()).toBe(false)
    expect(busyShown()).toBe(false)
  })

  it('a late tool event after done does not read as working again', async () => {
    mount()
    await waitFor(() => expect(stopShown()).toBe(true))
    act(() => {
      finish()
      frame(5, 'task.status', { taskId: TASK, status: 'done' })
    })
    await waitFor(() => expect(screen.getByText('已完成')).toBeTruthy())
    act(() => frame(6, 'tool.call', { taskId: TASK, callId: 'c2', name: 'file_read', args: { path: 'public/index.html' } }))
    expect(stopShown()).toBe(false)
    expect(busyShown()).toBe(false)
    expect(screen.getByText('已完成')).toBeTruthy()
  })

  it('the main chat drops the live state once the row ends after a lost stream', async () => {
    mountMain()
    await waitFor(() => expect(stopShown()).toBe(true))
    const root = document.querySelector('[data-running]')
    expect(root?.getAttribute('data-running')).toBe('1')

    act(() => stream?.error(new DOMException('aborted', 'AbortError')))
    finish()

    await waitFor(() => expect(stopShown()).toBe(false), { timeout: 3_000 })
    expect(document.querySelector('[data-running]')?.getAttribute('data-running')).toBe('0')
  })
})
