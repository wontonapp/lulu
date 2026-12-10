// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setCacheOwner } from '../src/lib/query-cache'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { ThemeProvider } from '../src/lib/theme'
import { AgentPage } from '../src/features/agents/agent-page'
import { WelcomePage } from '../src/features/pets/starter-page'

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const pet = {
  id: 'p1',
  ownerId: 'u1',
  characterId: 'cat',
  name: '小灰',
  via: 'default',
  status: 'active',
  createdAt: '2026-12-06T00:00:00.000Z',
  character: { id: 'cat', name: '小灰' },
  portrait: null,
  clips: [],
  unlocked: [],
}

let picked = false

async function stub(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
  if (url.endsWith('/api/mint/starter/cat')) {
    picked = true
    return json({ pet }, 201)
  }
  if (url.endsWith('/api/mint/starter')) {
    return json({
      available: !picked,
      picked: picked ? 'cat' : null,
      roles: picked ? [] : [{ id: 'cat', name: '小灰', animal: 'cat', portrait: null, clips: [] }],
    })
  }
  if (url.endsWith('/api/mint/pets')) {
    if (picked) await sleep(200)
    return json({ pets: picked ? [pet] : [] })
  }
  if (url.endsWith('/api/agent')) {
    return json({
      agent: { mainChatId: 'main-1', name: '小助手', persona: '', activePetId: null, pet: null, state: 'idle', tool: null, reaction: null, unread: 0 },
      chats: [],
      tasks: [],
    })
  }
  if (url.endsWith('/api/agent/activity')) return json({ roundId: null, state: 'idle', steps: [], tasks: [], batch: null, quota: null, updatedAt: new Date().toISOString() })
  if (url.endsWith('/api/tasks') || url.includes('/api/tasks?')) return json({ tasks: [] })
  if (url.endsWith('/api/projects')) return json({ projects: [] })
  if (url.endsWith('/api/contacts')) return json({ contacts: [], requests: [], groups: [] })
  if (url.endsWith('/api/dms')) return json({ dms: [] })
  if (url.includes('/api/groups')) return json({ groups: [] })
  if (url.endsWith('/api/auth/me?optional=1')) return json({ user: { id: 'u1', username: 'u1', role: 'member', displayName: 'u1' } })
  if (url.endsWith('/api/profile')) return json({ profile: {} })
  if (url.endsWith('/api/notifications?limit=50')) return json({ unread: 0, notifications: [] })
  if (url.includes('/api/memories')) return json({ enabled: true, memories: [] })
  if (url.includes('/api/tasks/') && url.includes('/history?limit')) return json({ rounds: [], liveFrom: 0, lastSeq: 0, nextBefore: null })
  if (url.includes('/api/tasks/') && url.includes('/events/history')) return json({ events: [], lastSeq: 0 })
  if (url.includes('/api/tasks/') && url.includes('/events?')) {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(': ready\n\n'))
        init?.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')))
      },
    })
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  if (url.endsWith('/healthz')) return json({ draining: false })
  if (/\/api\/tasks\/(task-1|main-1)$/.test(url)) return json({ task: { id: 'main-1', status: 'done', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }, canEdit: true })
  return json({})
}

function Path(): React.JSX.Element {
  const location = useLocation()
  return <div data-testid="path">{location.pathname}</div>
}

beforeEach(() => {
  setCacheOwner('u1')
  picked = false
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
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function mount(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <TooltipProvider>
          <MemoryRouter initialEntries={['/']}>
            <Path />
            <Routes>
              <Route path="/" element={<AgentPage />} />
              <Route path="/welcome" element={<WelcomePage />} />
            </Routes>
          </MemoryRouter>
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>
  )
}

describe('picking a starter cat opens the conversation once', () => {
  it('lands on the main chat without bouncing back to the welcome page', async () => {
    mount()
    expect(await screen.findByText('选它')).toBeTruthy()
    fireEvent.click(screen.getByText('选它'))

    expect(await screen.findByPlaceholderText('说点什么', {}, { timeout: 4_000 })).toBeTruthy()
    await waitFor(() => expect(screen.getByTestId('path').textContent).toBe('/'))
    await sleep(600)
    expect(screen.getByTestId('path').textContent).toBe('/')
    expect(screen.queryByText('已经选好了')).toBeNull()
  })
})
