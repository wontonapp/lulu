// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { AgentPage } from '../src/features/agents/agent-page'
import { batchText } from '../src/features/agents/data'
import { setCacheOwner } from '../src/lib/query-cache'
import { ThemeProvider } from '../src/lib/theme'
import { WorkspacePage } from '../src/pages/workspace'

const MAIN = 'main-1'
const TASK = 'task-1'
const at = (offset: number): string => new Date(Date.now() + offset).toISOString()

interface Scene {
  /** Status of the background task the main talk sent out. */
  taskStatus: string
  /** Main-talk rounds from the table, oldest first. */
  rounds: { id: string; status: 'done' | 'failed' }[]
  /** Journal of the background task, replayed from `liveFrom`. */
  events: { kind: string; payload: Record<string, unknown> }[]
  liveFrom: number
  /** Holds the main talk's row until released, to look at what paints before it lands. */
  mainRow?: Promise<void>
  /** What the cached overview says the lulu is doing. */
  agentState?: string
}
let scene: Scene
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

function stub(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
  const card = { id: TASK, kind: 'task', title: '查资料', status: scene.taskStatus, unread: false, createdAt: at(-60_000), updatedAt: at(-1_000) }
  if (url.endsWith('/api/tasks') || url.includes('/api/tasks?')) return Promise.resolve(json({ tasks: [card] }))
  if (url.endsWith('/api/projects')) return Promise.resolve(json({ projects: [] }))
  if (url.endsWith('/api/contacts')) return Promise.resolve(json({ contacts: [], requests: [], groups: [] }))
  if (url.endsWith('/api/dms')) return Promise.resolve(json({ dms: [] }))
  if (url.includes('/api/groups')) return Promise.resolve(json({ groups: [] }))
  if (url.endsWith('/api/auth/me?optional=1')) return Promise.resolve(json({ user: { id: 'u1', username: 'u1', role: 'member', displayName: 'u1' } }))
  if (url.endsWith('/api/agent')) {
    return Promise.resolve(json({ agent: { mainChatId: MAIN, name: '三花', state: scene.agentState ?? 'idle', pet: { id: 'p1', name: '三花', portrait: '/p.png', portraitSmall: '/p.png' }, activePetId: 'p1', unread: 0 }, chats: [], tasks: scene.taskStatus === 'done' ? [] : [card] }))
  }
  if (url.includes('/api/agent/activity')) return Promise.resolve(json({ roundId: null, state: 'idle', steps: [], tasks: [], batch: null, quota: null, updatedAt: at(0) }))
  if (url.endsWith('/api/mint/pets')) return Promise.resolve(json({ pets: [{ id: 'p1', name: '三花', portrait: '/p.png', clips: [] }] }))
  if (url.endsWith('/api/profile')) return Promise.resolve(json({ profile: {} }))
  if (url.endsWith('/api/notifications?limit=50')) return Promise.resolve(json({ unread: 0, notifications: [] }))
  if (url.includes('/api/memories')) return Promise.resolve(json({ enabled: true, memories: [] }))
  if (url.endsWith('/healthz')) return Promise.resolve(json({ draining: false }))
  if (url.includes(`/api/tasks/${MAIN}/history`)) {
    const rounds = scene.rounds.map((round, index) => ({
      round: { id: round.id, status: round.status, startedAt: at(-600_000 + index * 60_000), finishedAt: at(-590_000 + index * 60_000), summary: { tools: 0, durationMs: 5, ok: round.status === 'done', ...(round.status === 'failed' ? { error: 'boom', category: 'upstream_error' } : {}) } },
      user: { id: round.id, text: `第 ${index + 1} 句`, createdAt: at(-600_000 + index * 60_000) },
      bubbles: round.status === 'done' ? [{ id: `b-${round.id}`, roundId: round.id, type: 'text', text: `答 ${index + 1}`, createdAt: at(-590_000 + index * 60_000) }] : [],
    }))
    return Promise.resolve(json({ rounds: rounds.reverse(), liveFrom: 0, lastSeq: 0, nextBefore: null }))
  }
  if (url.includes('/events?')) {
    const task = url.includes(`/api/tasks/${TASK}/`)
    const after = Number(new URL(url, 'http://x').searchParams.get('after') ?? 0)
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder()
        controller.enqueue(encoder.encode(': ready\n\n'))
        if (task) scene.events.forEach((event, index) => {
          const seq = index + 1
          if (seq > after) controller.enqueue(encoder.encode(`id: ${seq}\ndata: ${JSON.stringify({ seq, ts: at(-30_000 + seq), kind: event.kind, payload: { taskId: TASK, roundId: 'r1', ...event.payload } })}\n\n`))
        })
        init?.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')))
      },
    })
    return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
  }
  const detail = url.match(/\/api\/tasks\/(task-1|main-1)(\?|$)/)
  if (detail) {
    const mine = detail[1] === TASK
    return (mine ? Promise.resolve() : (scene.mainRow ?? Promise.resolve())).then(() => json({
      task: { id: detail[1], kind: mine ? 'task' : 'main', status: mine ? scene.taskStatus : 'done', createdAt: at(-60_000), updatedAt: at(-1_000), finishedAt: null },
      canEdit: true,
      // The table keeps the asking round's rows: the user line and an assistant row with no text.
      messages: mine ? [
        { id: 'm-user', role: 'user', text: '查一下', seq: 1, roundId: 'r1', createdAt: at(-50_000) },
        { id: 'm-assistant', role: 'assistant', text: '', seq: 2, roundId: 'r1', createdAt: at(-40_000) },
      ] : [],
      liveFrom: mine ? scene.liveFrom : 0,
      lastSeq: mine ? scene.events.length : 0,
    }))
  }
  return Promise.resolve(json({}))
}

const ASKING: Scene['events'] = [
  { kind: 'task.created', payload: { prompt: '查一下' } },
  { kind: 'round.started', payload: {} },
  { kind: 'message.user', payload: { messageId: 'm-user', text: '查一下' } },
  { kind: 'task.status', payload: { status: 'running' } },
  { kind: 'message.assistant', payload: { messageId: 'm-assistant', state: 'start' } },
  { kind: 'tool.call', payload: { callId: 'c1', name: 'ask_user', args: { question: '要哪一种口味', options: ['原味', '海盐'] } } },
  { kind: 'ask.user', payload: { questionId: 'q1', question: '要哪一种口味', options: ['原味', '海盐'] } },
  { kind: 'message.bubble', payload: { messageId: 'b-ask', type: 'ask', questionId: 'q1', text: '要哪一种口味' } },
  { kind: 'tool.result', payload: { callId: 'c1', ok: true, result: 'asked' } },
  { kind: 'message.assistant', payload: { messageId: 'm-assistant', state: 'end' } },
  { kind: 'message.bubble', payload: { messageId: 'b-empty', type: 'text', text: '' } },
  { kind: 'task.status', payload: { status: 'waiting_user' } },
  { kind: 'round.finished', payload: { status: 'done', tools: 1, durationMs: 5, ok: true } },
]

beforeEach(() => {
  setCacheOwner('u1')
  scene = { taskStatus: 'done', rounds: [], events: [], liveFrom: 0 }
  vi.stubGlobal('fetch', vi.fn(stub))
  window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  globalThis.ResizeObserver = class { observe(): void {} unobserve(): void {} disconnect(): void {} } as unknown as typeof ResizeObserver
  globalThis.IntersectionObserver = class { root = null; rootMargin = ''; thresholds = []; observe(): void {} unobserve(): void {} disconnect(): void {} takeRecords(): [] { return [] } } as unknown as typeof IntersectionObserver
  Element.prototype.scrollTo = () => undefined
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function mount(path: string, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <TooltipProvider>
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route path="/" element={<AgentPage />} />
              <Route path="/t/:taskId" element={<WorkspacePage />} />
              <Route path="/welcome" element={<div />} />
            </Routes>
          </MemoryRouter>
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

const statusBar = (): HTMLElement | null => document.querySelector('[data-status-bar]')
const retry = (): Element | null => document.querySelector('[data-status-panel] [data-track="round.retry"]')
const openStatus = (): void => {
  const bar = statusBar()
  if (bar) act(() => void fireEvent.click(bar))
}

describe('a failed round in the status panel', () => {
  it('offers a retry while the failure is the newest round', async () => {
    scene.rounds = [{ id: 'r-ok', status: 'done' }, { id: 'r-bad', status: 'failed' }]
    mount('/')
    await screen.findByText('答 1')
    openStatus()
    await waitFor(() => expect(retry()).not.toBeNull())
  })

  it('says nothing about a failure that a later round already followed', async () => {
    scene.rounds = [{ id: 'r-bad', status: 'failed' }, { id: 'r-ok', status: 'done' }]
    mount('/')
    await screen.findByText('答 2')
    openStatus()
    // Nothing is left to show, so the tap opens no panel at all.
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(document.querySelector('[data-status-panel]')).toBeNull()
    expect(retry()).toBeNull()
  })

  it('keeps an old failure out of a panel opened for something else', async () => {
    scene.rounds = [{ id: 'r-bad', status: 'failed' }, { id: 'r-ok', status: 'done' }]
    scene.taskStatus = 'waiting_user'
    mount('/')
    await screen.findByText('答 2')
    await waitFor(() => expect(statusBar()?.tagName).toBe('BUTTON'))
    openStatus()
    await waitFor(() => expect(document.querySelector('[data-status-panel]')).not.toBeNull())
    expect(retry()).toBeNull()
  })
})

describe('coming back to the main talk', () => {
  const cachedRunning = { task: { id: MAIN, kind: 'main', status: 'running', createdAt: at(-600_000), updatedAt: at(-300_000), finishedAt: null }, canEdit: true, messages: [], liveFrom: 0, lastSeq: 0 }
  const claimsRun = (): boolean => document.querySelector('[data-running="1"]') !== null

  it('does not draw a run from a row that changed while the page was closed', async () => {
    scene.rounds = [{ id: 'r-ok', status: 'done' }]
    let release = (): void => undefined
    scene.mainRow = new Promise((resolve) => { release = resolve })
    // The overview may be as old as the row and still say it is working.
    scene.agentState = 'working'
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(['task', MAIN], cachedRunning)
    await client.invalidateQueries({ queryKey: ['task', MAIN], refetchType: 'none' })
    mount('/', client)
    await screen.findByText('答 1')
    expect(claimsRun()).toBe(false)
    expect(document.querySelector('[data-big]')).toBeNull()
    await act(async () => { release(); await scene.mainRow })
    await waitFor(() => expect(client.getQueryState(['task', MAIN])?.isInvalidated).toBe(false))
    expect(claimsRun()).toBe(false)
  })

  it('keeps showing a run the cache still vouches for', async () => {
    scene.rounds = [{ id: 'r-ok', status: 'done' }]
    scene.mainRow = new Promise(() => undefined)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(['task', MAIN], cachedRunning)
    mount('/', client)
    await screen.findByText('答 1')
    expect(claimsRun()).toBe(true)
  })
})

describe('the capsule with a task waiting', () => {
  it('says so before the panel opens and keeps the same line while it is open', async () => {
    scene.rounds = [{ id: 'r-ok', status: 'done' }]
    scene.taskStatus = 'waiting_user'
    mount('/')
    await screen.findByText('答 1')
    await waitFor(() => expect(statusBar()?.tagName).toBe('BUTTON'))
    const closed = statusBar()!.textContent
    expect(closed).not.toBe('三花')
    openStatus()
    await waitFor(() => expect(document.querySelector('[data-status-panel]')).not.toBeNull())
    expect(statusBar()!.textContent).toBe(closed)
  })
})

describe('tasks in the status panel', () => {
  it('opens a task from its row and keeps the stop button', async () => {
    scene.rounds = [{ id: 'r-ok', status: 'done' }]
    scene.taskStatus = 'waiting_user'
    scene.events = ASKING
    scene.liveFrom = 2
    mount('/')
    await screen.findByText('答 1')
    await waitFor(() => expect(statusBar()?.tagName).toBe('BUTTON'))
    openStatus()
    const panel = await waitFor(() => {
      const found = document.querySelector('[data-status-panel]')
      expect(found).not.toBeNull()
      return found!
    })
    expect(panel.querySelector('[data-track="task.stop"]')).not.toBeNull()
    const row = panel.querySelector<HTMLAnchorElement>(`a[href="/t/${TASK}"]`)
    expect(row).not.toBeNull()
    act(() => void fireEvent.click(row!))
    expect(await screen.findByRole('button', { name: '海盐' })).toBeTruthy()
  })
})

describe('a task waiting for an answer', () => {
  it('shows the question and its options when opened cold', async () => {
    scene.taskStatus = 'waiting_user'
    scene.events = ASKING
    // What the server hands out for a round that asked: its own start.
    scene.liveFrom = 2
    mount(`/t/${TASK}`)
    const group = await screen.findByRole('group')
    expect(group.textContent).toContain('要哪一种口味')
    expect(screen.getByRole('button', { name: '原味' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '海盐' })).toBeTruthy()
    // The round is in the table and in the replay; it still shows once.
    expect(screen.getAllByText('查一下')).toHaveLength(1)
  })
})

describe('the capsule line for a batch', () => {
  it('does not count a waiting task as being worked on', () => {
    const working = batchText({ working: 1, waiting: 0 })
    const waiting = batchText({ working: 0, waiting: 1 })
    expect(working).not.toBeNull()
    expect(waiting).not.toBeNull()
    expect(waiting).not.toBe(working)
    expect(batchText({ working: 1, waiting: 1 })).not.toBe(batchText({ working: 2, waiting: 0 }))
  })

  it('goes away once every task has ended', () => {
    expect(batchText({ working: 0, waiting: 0 })).toBeNull()
  })
})
