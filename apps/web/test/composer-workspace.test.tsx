// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { ThemeProvider } from '../src/lib/theme'
import { WorkspacePage } from '../src/pages/workspace'
import { setCacheOwner } from '../src/lib/query-cache'

const ID = 'job-1'
let status = 'done'
let kind = 'side'

const json = (body: unknown, code = 200) => new Response(JSON.stringify(body), { status: code, headers: { 'content-type': 'application/json' } })

function stub(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
  if (url.endsWith('/api/auth/me?optional=1')) return Promise.resolve(json({ user: { id: 'u1', username: 'u1', role: 'member', displayName: 'u1' } }))
  if (url.endsWith('/api/agent')) return Promise.resolve(json({ agent: { mainChatId: 'main-1', name: '三花', state: 'idle', pet: { id: 'p1', name: '三花', portrait: '/p.png', portraitSmall: '/p.png' }, activePetId: 'p1', unread: 0 }, chats: [], tasks: [] }))
  if (url.endsWith('/api/agent/activity')) return Promise.resolve(json({ roundId: null, steps: [], tasks: [], batch: null, quota: null, updatedAt: new Date().toISOString() }))
  if (url.endsWith('/api/mint/pets')) return Promise.resolve(json({ pets: [{ id: 'p1', name: '三花', portrait: '/p.png', clips: [] }] }))
  if (url.endsWith('/api/profile')) return Promise.resolve(json({ profile: {} }))
  if (url.endsWith('/api/notifications?limit=50')) return Promise.resolve(json({ unread: 0, notifications: [] }))
  if (url.endsWith('/api/contacts')) return Promise.resolve(json({ contacts: [], requests: [], groups: [] }))
  if (url.endsWith('/api/dms')) return Promise.resolve(json({ dms: [] }))
  if (url.includes('/api/groups')) return Promise.resolve(json({ groups: [] }))
  if (url.endsWith('/healthz')) return Promise.resolve(json({ draining: false }))
  if (url.endsWith('/api/projects')) return Promise.resolve(json({ projects: [] }))
  if (url.endsWith('/api/tasks') || url.includes('/api/tasks?')) return Promise.resolve(json({ tasks: [{ id: ID, kind, title: '一件事', status, mine: true, createdAt: new Date().toISOString() }] }))
  if (url.includes(`/api/tasks/${ID}`) && url.includes('/events/history')) return Promise.resolve(json({ events: [], lastSeq: 0 }))
  if (url.includes(`/api/tasks/${ID}`) && url.includes('/events?')) {
    const body = new ReadableStream<Uint8Array>({ start: (controller) => controller.enqueue(new TextEncoder().encode(': ready\n\n')) })
    return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
  }
  if (url.includes(`/api/tasks/${ID}`) && init?.method !== 'POST') return Promise.resolve(json({ task: { id: ID, kind, status, mine: true }, canEdit: true, messages: [{ id: 'm0', seq: 1, role: 'user', text: '先前的话', attachments: [], reactions: [], dynamic: { custom: { seq: 1 } }, createdAt: new Date().toISOString() }], liveFrom: 0, lastSeq: 1 }))
  return Promise.resolve(json({}))
}

beforeEach(() => {
  setCacheOwner('u1')
  vi.stubGlobal('fetch', vi.fn(stub))
  window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  globalThis.IntersectionObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof IntersectionObserver
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver
})
afterEach(() => {
  cleanup()
  sessionStorage.clear()
  vi.unstubAllGlobals()
})

function mount(path: string) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ThemeProvider>
        <TooltipProvider>
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route path="/side/:taskId" element={<WorkspacePage />} />
              <Route path="/t/:taskId" element={<WorkspacePage />} />
            </Routes>
          </MemoryRouter>
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

const stop = () => screen.queryByRole('button', { name: '停止' })
const send = async () => (await screen.findByRole('button', { name: '发送' })) as HTMLButtonElement

describe.each([
  ['side chat', 'side', `/side/${ID}`],
  ['task page', 'task', `/t/${ID}`],
])('the %s input follows the task state', (_name, taskKind, path) => {
  beforeEach(() => {
    kind = taskKind
  })

  it('idle: send only', async () => {
    status = 'done'
    mount(path)
    expect((await send()).disabled).toBe(true)
    expect(stop()).toBeNull()
  })

  it('working and empty: stop beside a send that cannot be pressed', async () => {
    status = 'running'
    mount(path)
    await waitFor(() => expect(stop()).not.toBeNull())
    expect((await send()).disabled).toBe(true)
  })

  it('working with a sentence: both can be pressed', async () => {
    status = 'running'
    mount(path)
    await waitFor(() => expect(stop()).not.toBeNull())
    // The task page also has a terminal; the composer is the box that takes the sentence.
    fireEvent.change(document.querySelector('textarea[name="input"]')!, { target: { value: '顺便' } })
    expect(stop()!.hasAttribute('disabled')).toBe(false)
    expect((await send()).disabled).toBe(false)
  })

  it('waiting for an answer: no stop, only send', async () => {
    status = 'waiting_user'
    mount(path)
    expect((await send()).disabled).toBe(true)
    // Let the row settle: a stop that only shows up late would still be wrong.
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(stop()).toBeNull()
  })
})
