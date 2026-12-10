// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { AgentRail } from '../src/features/agents/agent-rail'
import { Conversation } from '../src/features/agents/conversation'
import { setCacheOwner } from '../src/lib/query-cache'

import { findLinkTo } from './find'

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
let phone = true

beforeEach(() => {
  setCacheOwner('u1', true)
  Element.prototype.scrollTo = (() => undefined) as Element['scrollTo']
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
    if (url.endsWith('/api/auth/me')) return Promise.resolve(json({ user: { id: 'u1', username: 'u1', role: 'member' } }))
    if (url.includes('/api/agent')) return Promise.resolve(json({ agent: { name: '三花', state: 'idle', unread: 0, mainChatId: 'm1' }, chats: [], tasks: [] }))
    if (url.includes('/api/contacts')) return Promise.resolve(json({ contacts: [], requests: [], outgoing: [], blockedBy: [], me: null, groups: [] }))
    if (url.includes('/api/dms')) return Promise.resolve(json({ dms: [] }))
    if (url.includes('/api/groups')) return Promise.resolve(json({ groups: [] }))
    if (url.includes('/api/notifications')) return Promise.resolve(json({ unread: 0, notifications: [] }))
    return Promise.resolve(json({}))
  }))
  window.matchMedia = ((query: string) => ({ matches: phone && query.includes('max-width: 767px'), media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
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

function mount(element: React.ReactElement) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TooltipProvider>
        <MemoryRouter initialEntries={['/']}>
          <Routes>
            <Route path="/" element={element} />
            <Route path="/lulu" element={<span data-testid="lulu-page">噜噜页</span>} />
            <Route path="/pets" element={<span data-testid="pets-page">我的噜噜页</span>} />
          </Routes>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  )
}

describe('the ways into the lulu page', () => {
  it.each([['手机'], ['电脑']])('opens it from the first row of the avatar menu (%s)', async (device) => {
    phone = device === '手机'
    mount(
      <Conversation
        name="三花"
        portrait={null}
        state="idle"
        clip={null}
        rounds={[]}
        liveRoundId={null}
        running={false}
        ask={null}
        sideChats={[]}
        onOpenPage={() => undefined}
        onAnswer={async () => undefined}
        onStop={() => undefined}
        onSend={async () => undefined}
      />,
    )
    fireEvent.click(await screen.findByRole('button', { name: '三花' }))
    const first = await waitFor(() => {
      const link = document.querySelector<HTMLAnchorElement>('[role="dialog"] a, [role="menu"] a')
      if (!link) throw new Error('menu not open')
      return link
    })
    expect(first.getAttribute('href')).toBe('/lulu')
    fireEvent.click(first)
    expect(await screen.findByTestId('lulu-page')).toBeTruthy()
  })

  it('opens it from the title of the left column on a wide screen', async () => {
    phone = false
    mount(<AgentRail />)
    const title = await findLinkTo('/lulu')
    fireEvent.click(title)
    expect(await screen.findByTestId('lulu-page')).toBeTruthy()
  })
})
