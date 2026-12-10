// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DmView } from '@cellar/shared'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { DmPage } from '../src/features/friends/dm-page'
import { setCacheOwner } from '../src/lib/query-cache'

vi.mock('../src/features/tasks/queries', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/features/tasks/queries')>()), uploadToTask: async () => [] }))

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
let view: Partial<DmView> = {}
const patches: { url: string; body: string }[] = []

beforeEach(() => {
  setCacheOwner('u1')
  window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  Element.prototype.scrollTo = (() => undefined) as Element['scrollTo']
  patches.length = 0
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
    const method = init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')
    if (method === 'PATCH') {
      const body = init?.body ? String(init.body) : typeof input === 'object' && 'json' in input ? JSON.stringify(await input.clone().json()) : ''
      patches.push({ url, body })
      view = { ...view, trusted: false }
      return json({ trusted: false })
    }
    if (url.endsWith('/notes')) return Promise.resolve(json({ pinned: [], memories: [] }))
    if (url.endsWith('/brief')) return Promise.resolve(json({ text: '' }))
    if (url.includes('/api/agent')) return Promise.resolve(json({ agent: { name: '小灰', state: 'idle', unread: 0, mainChatId: 'm1' }, chats: [], tasks: [] }))
    if (url.includes('/api/notifications')) return Promise.resolve(json({ unread: 0, notifications: [] }))
    if (url.includes('/api/pets')) return Promise.resolve(json({ pets: [] }))
    if (url.includes('/api/contacts')) return Promise.resolve(json({ contacts: [], requests: [] }))
    if (url.endsWith('/api/dms')) return Promise.resolve(json({ dms: [] }))
    return Promise.resolve(json({ dm: {
    id: 'd1',
    taskId: 't1',
    peer: { userId: 'u2', name: '林', username: 'lin', image: null, humanButton: 'may' },
    takeoverUntil: 0,
    humanAsked: false,
    peerTakeover: false,
    introSeen: true,
    typing: false,
    typingName: null,
    messages: [],
    mayAskHuman: true,
    ...view,
    } }))
  }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function page() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/dm/t1']}>
        <TooltipProvider>
          <Routes>
            <Route path="/dm/:taskId" element={<DmPage />} />
          </Routes>
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('dm trust', () => {
  it('toggles trust from the settings dialog', async () => {
    view = { trusted: true }
    page()
    fireEvent.click(await screen.findByLabelText('私聊设置'))
    fireEvent.click(await screen.findByRole('switch', { name: '信任这个好友' }))
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0]?.url).toContain('/api/contacts/u2')
    expect(JSON.parse(patches[0]!.body)).toEqual({ trusted: false })
    await waitFor(() => expect(screen.getByRole('switch', { name: '信任这个好友' }).getAttribute('aria-checked')).toBe('false'))
  })
})

describe('who answers in a dm', () => {
  it('says the reply landed instead of claiming you are still replying', async () => {
    view = {
      takeoverUntil: Date.now() + 60_000,
      messages: [
        { id: 'm1', seq: 1, role: 'user', text: '你帮我看看', attachments: [], reactions: [], createdAt: new Date().toISOString(), mine: true, agent: false, agentName: '阿青的噜噜' },
        { id: 'm2', seq: 2, role: 'assistant', text: '看过了，没问题', attachments: [], reactions: [], createdAt: new Date().toISOString(), mine: false, agent: true, agentName: '林的小白' },
      ],
    }
    page()
    const line = await screen.findByText(/你也可以接着说/)
    expect(line.textContent).toContain('回了')
    expect(screen.queryByText(/亲自回复/)).toBeNull()
    expect(screen.getByText(/30 分钟不回/).textContent).toContain('回了')
  })

  it('names the lulu when its reply is the last word, even while the person may take over', async () => {
    view = {
      peerTakeover: true,
      peerTakeoverUntil: Date.now() + 60_000,
      takeoverUntil: Date.now() + 60_000,
      messages: [{ id: 'm1', seq: 1, role: 'assistant', text: '我看过行程了', attachments: [], reactions: [], createdAt: new Date().toISOString(), mine: false, agent: true, agentName: '林的小白' }],
    }
    page()
    expect(await screen.findByText(/噜噜先回/)).toBeTruthy()
    expect(screen.getByLabelText('噜噜')).toBeTruthy()
    expect(screen.queryByText('AI')).toBeNull()
    expect(screen.getByRole('button', { name: '让噜噜帮我拟一句' }).textContent).toContain('拟一句')
  })

  it('does not send while Enter is only picking a word in the input method', async () => {
    view = {}
    page()
    const box = await screen.findByRole('textbox')
    fireEvent.change(box, { target: { value: '你好' } })
    const posts = (): number => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST').length
    const before = posts()
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 229 })
    await new Promise((done) => setTimeout(done, 50))
    expect(posts()).toBe(before)
    expect((box as HTMLTextAreaElement).value).toBe('你好')
  })
})

describe('dm pictures', () => {
  it('shows pure pictures without empty bubbles from either side', async () => {
    const at = new Date().toISOString()
    view = { messages: [
      { id: 'm1', seq: 1, role: 'user', text: '', attachments: ['uploads/a.png'], reactions: [], createdAt: at, mine: true, agent: false, agentName: null },
      { id: 'm2', seq: 2, role: 'assistant', text: '', attachments: ['uploads/b.png'], reactions: [], createdAt: at, mine: false, agent: true, agentName: '林的小白' },
    ] }
    page()
    await waitFor(() => expect(document.querySelectorAll('[data-image-message]')).toHaveLength(2))
    expect(document.querySelectorAll('[data-bubble]')).toHaveLength(0)
    expect(document.querySelectorAll('[data-image-message] time')).toHaveLength(2)
  })
})

describe('dm pictures on their way', () => {
  it('take the picture row without an empty bubble', async () => {
    view = { messages: [] }
    page()
    await waitFor(() => expect(screen.getByRole('textbox')).toBeTruthy())
    const original = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
      return url.includes('/messages') ? new Promise(() => undefined) : original(input, init)
    }))
    const input = document.querySelector('input[type=file]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['x'], 'p.png', { type: 'image/png' })] } })
    fireEvent.click(await screen.findByRole('button', { name: '发送' }))
    await waitFor(() => expect(document.querySelector('[data-pending]')).toBeTruthy())
    const pending = document.querySelector('[data-pending]') as HTMLElement
    expect(pending.querySelector('[role=group]')).toBeTruthy()
  })
})

describe('dm picture failure', () => {
  it('shows one failure action and no empty bubble, then retries or deletes', async () => {
    view = { messages: [] }
    page()
    await waitFor(() => expect(screen.getByRole('textbox')).toBeTruthy())
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('{}', { status: 500 }))))
    const input = document.querySelector('input[type=file]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['x'], 'p.png', { type: 'image/png' })] } })
    fireEvent.click(await screen.findByRole('button', { name: '发送' }))
    await screen.findByRole('button', { name: '没发出去' })
    expect(document.querySelectorAll('[data-pending] [aria-label="没发出去"]')).toHaveLength(1)
    expect(document.querySelector('[data-pending] [data-bubble]')).toBeNull()
    fireEvent.pointerDown(screen.getByRole('button', { name: '没发出去' }), { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByText('重新发送'))
    await waitFor(() => expect(document.querySelector('[data-pending]')?.getAttribute('data-pending')).toBe('sending'))
    await waitFor(() => expect(document.querySelector('[data-pending]')?.getAttribute('data-pending')).toBe('failed'))
    fireEvent.pointerDown(await screen.findByRole('button', { name: '没发出去' }), { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByText('删除'))
    await waitFor(() => expect(document.querySelector('[data-pending]')).toBeNull())
  })
})
