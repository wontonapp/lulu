// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { App } from '../src/App'
import { setCacheOwner } from '../src/lib/query-cache'

import { backButtons, findBack, findLinkTo, linkTo } from './find'

/** Pages whose code never arrives while a test looks at the wait. */
vi.mock('../src/features/me/me-page', () => new Promise(() => undefined))

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
const MAIN = 'main-1'

function stub(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
  if (url.includes('/help/')) return Promise.resolve(new Response('# 帮助\n', { status: 200 }))
  if (url.includes('/api/auth/me')) return Promise.resolve(json({ user: { id: 'u1', username: 'ada', role: 'member' } }))
  if (url.endsWith('/api/agent')) return Promise.resolve(json({ agent: { mainChatId: MAIN, name: '三花', state: 'idle', pet: { id: 'p1', name: '三花', portrait: '/p.png', portraitSmall: '/p.png' }, activePetId: 'p1', unread: 0 }, chats: [], tasks: [] }))
  if (url.endsWith('/api/agent/activity')) return Promise.resolve(json({ roundId: null, state: 'idle', steps: [], tasks: [], batch: null, quota: null, updatedAt: new Date().toISOString() }))
  if (url.endsWith('/api/mint/pets')) return Promise.resolve(json({ pets: [{ id: 'p1', name: '三花', portrait: '/p.png', clips: [] }] }))
  if (url.includes('/events')) {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(': ready\n\n'))
        init?.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')))
      },
    })
    return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
  }
  if (url.includes('/history?limit')) return Promise.resolve(json({ liveFrom: 0, lastSeq: 0, nextBefore: null, rounds: [] }))
  if (/\/api\/tasks\/main-1(\?|$)/.test(url)) return Promise.resolve(json({ task: { id: MAIN, status: 'done', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), finishedAt: new Date().toISOString() }, canEdit: true, messages: [], liveFrom: 0, lastSeq: 0 }))
  if (url.includes('/api/notifications')) return Promise.resolve(json({ unread: 0, notifications: [] }))
  if (url.endsWith('/api/tasks') || url.includes('/api/tasks?')) return Promise.resolve(json({ tasks: [] }))
  if (url.endsWith('/api/contacts')) return Promise.resolve(json({ contacts: [], requests: [], groups: [] }))
  if (url.endsWith('/api/dms')) return Promise.resolve(json({ dms: [] }))
  if (url.includes('/api/groups')) return Promise.resolve(json({ groups: [] }))
  return Promise.resolve(json({}))
}

beforeEach(() => {
  setCacheOwner('u1')
  localStorage.clear()
  vi.stubGlobal('fetch', vi.fn(stub))
  window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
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

function open(path: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]} useTransitions={false}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/** The part of the screen the eyes cover; null when they cover all of it. */
async function waitingBox(): Promise<Element | null> {
  const eyes = await screen.findByRole('status', undefined, { timeout: 3000 })
  return eyes.closest('[data-page-area]')
}

describe('a slow page opened on a computer', () => {
  it('covers the conversation and leaves the rail beside it', async () => {
    open('/')
    const entry = await findLinkTo('/me', 10_000)
    await screen.findByRole('textbox', undefined, { timeout: 10_000 })

    fireEvent.click(entry)
    const box = await waitingBox()
    expect(linkTo('/me')).toBe(entry)
    expect(box).not.toBeNull()
    expect(box!.contains(entry)).toBe(false)
  })

  it('says it is waiting on a page that has no shell around it', async () => {
    open('/help')
    fireEvent.click(await findBack(10_000))
    await act(() => new Promise((done) => setTimeout(done, 400)))
    expect(await waitingBox()).toBeNull()
    expect(backButtons()).toHaveLength(1)
  })
})
