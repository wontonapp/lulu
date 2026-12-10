// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { AgentRail } from '../src/features/agents/agent-rail'
import { TasksPage } from '../src/features/agents/tasks-page'
import { MessagesPage } from '../src/features/notifications/messages-page'
import { setCacheOwner } from '../src/lib/query-cache'
import { ThemeProvider } from '../src/lib/theme'
import { WorkspacePage } from '../src/pages/workspace'

/**
 * A chat the owner opened (`side`) and a card the lulu sent out (`task`) are
 * one thing to the reader: one list, one way to start a new one. Each still
 * opens on its own page and keeps what that page could do.
 */

type Row = { id: string; kind: 'side' | 'task'; status: string; at: string; pinned?: boolean }

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const tuple = (row: Row) => [row.id, row.kind, `title-${row.id}`, row.status, row.at, false, null, row.pinned ?? false]

let rows: Row[] = []
const calls: { method: string; url: string; body: unknown }[] = []

function stub(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
  const method = init?.method ?? 'GET'
  calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : null })
  const path = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0]!
  const one = /^\/api\/tasks\/([^/]+)$/.exec(path)?.[1]
  if (path === '/api/agent') {
    const sides = rows.filter((row) => row.kind === 'side')
    const cards = rows.filter((row) => row.kind === 'task')
    return Promise.resolve(json({
      agent: { mainChatId: 'main-1', name: '三花', state: 'idle', pet: null, activePetId: null, unread: 0 },
      chats: sides.map(tuple),
      tasks: cards.map(tuple),
      chatCount: sides.length,
      taskCount: cards.length,
    }))
  }
  if (path === '/api/agent/all') return Promise.resolve(json({ chats: [], tasks: [] }))
  if (path === '/api/agent/chats' && method === 'POST') return Promise.resolve(json({ chat: { id: 'made-1', kind: 'side', title: '', status: 'done', unread: false, updatedAt: '2026-12-10T10:00:00.000Z' } }, 201))
  if (path === '/api/agent/chats') return Promise.resolve(json({ chats: [] }))
  if (path === '/api/tasks') {
    return Promise.resolve(json({ tasks: rows.map((row) => ({ id: row.id, kind: row.kind, title: `title-${row.id}`, status: row.status, mine: true, createdAt: row.at })) }))
  }
  if (path.endsWith('/to-main') && method === 'POST') return Promise.resolve(json({ ok: true }))
  if (path.includes('/events/history')) return Promise.resolve(json({ events: [], lastSeq: 0 }))
  if (path.endsWith('/events')) {
    return Promise.resolve(new Response(new ReadableStream({ start: (controller) => controller.enqueue(new TextEncoder().encode(': ready\n\n')) }), { status: 200, headers: { 'content-type': 'text/event-stream' } }))
  }
  if (one && method === 'GET') {
    const row = rows.find((candidate) => candidate.id === one)
    const at = '2026-12-10T09:00:00.000Z'
    return Promise.resolve(json({
      task: { id: one, kind: row?.kind ?? 'side', status: 'done', mine: true },
      canEdit: true,
      messages: [
        { id: `${one}-u`, seq: 1, role: 'user', roundId: 'r1', text: '做个小网页', attachments: [], reactions: [], createdAt: at },
        { id: `${one}-a`, seq: 2, role: 'assistant', roundId: 'r1', text: '做好了', attachments: [], reactions: [], createdAt: at },
      ],
      liveFrom: 0,
      lastSeq: 2,
    }))
  }
  if (path === '/api/auth/me') return Promise.resolve(json({ user: { id: 'u1', username: 'u1', role: 'member', displayName: 'u1' } }))
  if (path === '/api/contacts') return Promise.resolve(json({ contacts: [], requests: [], outgoing: [], blockedBy: [], me: null }))
  if (path === '/api/dms') return Promise.resolve(json({ dms: [] }))
  if (path.startsWith('/api/groups')) return Promise.resolve(json({ groups: [] }))
  if (path === '/api/projects') return Promise.resolve(json({ projects: [] }))
  if (path === '/api/notifications') return Promise.resolve(json({ unread: 0, notifications: [] }))
  if (path === '/api/agent/activity') return Promise.resolve(json({ roundId: null, steps: [], tasks: [], batch: null, quota: null, updatedAt: '2026-12-10T10:00:00.000Z' }))
  return Promise.resolve(json({}))
}

function media(phone: boolean): void {
  window.matchMedia = ((query: string) => ({
    matches: phone && query.includes('max-width: 767px'),
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
}

beforeEach(() => {
  setCacheOwner('u1')
  rows = []
  calls.length = 0
  vi.stubGlobal('fetch', vi.fn(stub))
  media(true)
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** The rail mounts only the rows its box can show; jsdom lays nothing out, so give every box a size. */
function sized(): void {
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(600)
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(256)
}

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>
}
const where = (): string => screen.getByTestId('where').textContent ?? ''

function mount(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <TooltipProvider>
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route path="/rail" element={<AgentRail />} />
              <Route path="/messages" element={<MessagesPage />} />
              <Route path="/tasks" element={<TasksPage />} />
              <Route path="/side/new" element={<WorkspacePage />} />
              <Route path="/side/:taskId" element={<WorkspacePage />} />
              <Route path="/t/:taskId" element={<WorkspacePage />} />
              <Route path="*" element={<div />} />
            </Routes>
            <Where />
          </MemoryRouter>
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

/** A task row is the link to its page: `/side/:id` for one the owner opened, `/t/:id` for a sent-out card. */
const TASK_LINK = 'a[href^="/side/"], a[href^="/t/"]'
/** The rows of the one task list, top to bottom, by the id their link opens. */
const listed = (): string[] => [...document.querySelectorAll(TASK_LINK)].map((row) => row.getAttribute('href')!.split('/').pop()!)
const row = (id: string): HTMLElement => document.querySelector<HTMLElement>(`a[href="/side/${id}"], a[href="/t/${id}"]`)!

/** Two of each kind: one still going, one finished, at times that interleave; plus a finished one pinned, oldest of all. */
const MIXED: Row[] = [
  { id: 'side-pinned', kind: 'side', status: 'done', at: '2026-12-10T05:00:00.000Z', pinned: true },
  { id: 'side-old', kind: 'side', status: 'done', at: '2026-12-10T08:00:00.000Z' },
  { id: 'side-live', kind: 'side', status: 'running', at: '2026-12-10T07:00:00.000Z' },
  { id: 'card-new', kind: 'task', status: 'done', at: '2026-12-10T09:00:00.000Z' },
  { id: 'card-ask', kind: 'task', status: 'waiting_user', at: '2026-12-10T06:00:00.000Z' },
]
/** Pinned first even when finished, then work still going, then everything else newest first, whatever started it. */
const MIXED_ORDER = ['side-pinned', 'side-live', 'card-ask', 'card-new', 'side-old']

describe('one task list', () => {
  it.each([['/tasks', true], ['/messages', true], ['/rail', false]])('lists side chats and sent-out tasks together on %s', async (path, phone) => {
    media(phone)
    if (!phone) sized()
    rows = MIXED
    mount(path)
    await waitFor(() => expect(listed()).toEqual(MIXED_ORDER))
  })

  it('opens each row on its own page', async () => {
    rows = MIXED
    mount('/tasks')
    await waitFor(() => expect(listed()).toHaveLength(MIXED.length))
    fireEvent.click(row('side-old'))
    await waitFor(() => expect(where()).toBe('/side/side-old'))
    cleanup()
    mount('/tasks')
    await waitFor(() => expect(listed()).toHaveLength(MIXED.length))
    fireEvent.click(row('card-new'))
    await waitFor(() => expect(where()).toBe('/t/card-new'))
  })

  it('gives a finished side chat no status word but keeps the finished card\'s', async () => {
    rows = [
      { id: 'side-done', kind: 'side', status: 'done', at: '2026-12-10T08:00:00.000Z' },
      { id: 'card-done', kind: 'task', status: 'done', at: '2026-12-10T08:00:00.000Z' },
    ]
    mount('/tasks')
    await waitFor(() => expect(listed()).toHaveLength(2))
    const text = (id: string): string => row(id).textContent!.replace(`title-${id}`, '').trim()
    expect(text('side-done')).toBe('')
    expect(text('card-done')).not.toBe('')
  })
})

describe('a new task', () => {
  it.each([['/tasks', true], ['/messages', true], ['/rail', false]])('starts from %s and opens the new chat', async (path, phone) => {
    media(phone)
    if (!phone) sized()
    mount(path)
    fireEvent.click(await screen.findByRole('button', { name: /新建/ }))
    await waitFor(() => expect(calls.some((call) => call.method === 'POST' && call.url.endsWith('/api/agent/chats'))).toBe(true))
    await waitFor(() => expect(where()).toBe('/side/made-1'))
  })
})

describe('a side chat in the task list', () => {
  it('still sends a reply to the main chat; a sent-out card does not offer it', async () => {
    media(false)
    rows = MIXED
    mount('/tasks')
    await waitFor(() => expect(listed()).toHaveLength(MIXED.length))
    fireEvent.click(row('side-old'))
    const send = await screen.findByRole('button', { name: /主对话/ }, { timeout: 3000 })
    fireEvent.click(send)
    await waitFor(() => expect(calls.find((call) => call.method === 'POST' && call.url.endsWith('/api/tasks/side-old/to-main'))?.body).toEqual({ roundId: 'r1' }))

    cleanup()
    mount('/tasks')
    await waitFor(() => expect(listed()).toHaveLength(MIXED.length))
    fireEvent.click(row('card-new'))
    await waitFor(() => expect(screen.getByText('做好了')).toBeTruthy(), { timeout: 3000 })
    expect(screen.queryByRole('button', { name: /主对话/ })).toBeNull()
  })
})
