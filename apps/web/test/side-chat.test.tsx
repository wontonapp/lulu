// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { ThemeProvider } from '../src/lib/theme'
import { WorkspacePage } from '../src/pages/workspace'

const SIDE = 'side-1'
const MAIN = 'main-1'
let sse: ReadableStreamDefaultController<Uint8Array>
const calls: string[] = []

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function stub(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
  calls.push(`${init?.method ?? 'GET'} ${url}`)
  if (url.endsWith('/api/tasks') || url.includes('/api/tasks?')) return Promise.resolve(json({ tasks: [{ id: SIDE, kind: 'side', title: '旁聊 1', status: 'done', createdAt: new Date().toISOString() }] }))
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
  if (url.endsWith('/healthz')) return Promise.resolve(json({ draining: false }))
  if (url.includes('/messages') && init?.method === 'POST') return Promise.resolve(json({ queued: false }, 202))
  if (url.endsWith('/api/agent/chats') && init?.method === 'POST') return Promise.resolve(json({ chat: { id: 'new-1' } }, 201))
  if (url.endsWith(`/api/tasks/${SIDE}`)) return Promise.resolve(json({ task: { id: SIDE, status: 'done' }, canEdit: true }))
  return Promise.resolve(json({}))
}

function frame(seq: number, kind: string, payload: Record<string, unknown>): void {
  sse.enqueue(new TextEncoder().encode(`id: ${seq}\ndata: ${JSON.stringify({ seq, ts: new Date().toISOString(), kind, payload })}\n\n`))
}

beforeEach(() => {
  calls.length = 0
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
    await waitFor(() => expect(screen.getByText('旁聊 1')).toBeTruthy())
    expect(screen.queryByText('已完成')).toBeNull()

    const composer = document.querySelector('textarea') as HTMLTextAreaElement
    fireEvent.change(composer, { target: { value: '做一个小网页' } })
    fireEvent.click(screen.getByLabelText('发送'))

    await waitFor(() => expect(calls).toContain(`POST /api/tasks/${SIDE}/messages`))
    expect(calls).not.toContain(`POST /api/tasks/${MAIN}/messages`)

    await act(async () => {
      frame(1, 'round.started', { taskId: SIDE, roundId: 'r1' })
      frame(2, 'message.user', { taskId: SIDE, messageId: 'm1', text: '做一个小网页' })
      frame(3, 'task.status', { taskId: SIDE, status: 'running' })
      frame(4, 'tool.call', { taskId: SIDE, callId: 'c1', name: 'file.write', args: { path: 'public/index.html' } })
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
})
