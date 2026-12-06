// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Conversation } from '../src/features/agents/conversation'

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
const request = { userId: 'u2', name: '同事', username: 'mate', image: null, status: 'pending_in', starred: false }
const thread = { id: 'd1', taskId: 't1', peer: { userId: 'u2', name: '同事', image: null }, lastMessage: '在吗', unread: 1, takeover: false, typing: false, updatedAt: new Date().toISOString() }
let pending: unknown[] = []
let dms: unknown[] = []
Element.prototype.scrollTo = (() => undefined) as Element['scrollTo']

function stub(input: RequestInfo | URL): Promise<Response> {
  const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
  if (url.endsWith('/api/contacts')) return Promise.resolve(json({ contacts: [], requests: pending, outgoing: [], blockedBy: [], me: null }))
  if (url.endsWith('/api/dms')) return Promise.resolve(json({ dms }))
  return Promise.resolve(json({}))
}

beforeEach(() => {
  pending = []
  dms = []
  vi.stubGlobal('fetch', vi.fn(stub))
  window.matchMedia = ((query: string) => ({
    matches: query.includes('max-width: 767px'),
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route
            path="/"
            element={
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
              />
            }
          />
          <Route path="/contacts" element={<div>通讯录页</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { client, view }
}

describe('the phone chat header', () => {
  it('leaves the address book to the message page', async () => {
    mount()
    await screen.findByRole('button', { name: '三花' })
    expect(screen.queryByLabelText('通讯录')).toBeNull()
  })
})
