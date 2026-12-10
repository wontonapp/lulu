// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { DmPage } from '../src/features/friends/dm-page'
import { setCacheOwner } from '../src/lib/query-cache'

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
/** The other side's lulu is answering. */
let replying = false

beforeEach(() => {
  setCacheOwner('u1')
  URL.createObjectURL ??= () => ''
  URL.revokeObjectURL ??= () => undefined
  window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  Element.prototype.scrollTo = (() => undefined) as Element['scrollTo']
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
    if (url.endsWith('/notes')) return json({ pinned: [], memories: [] })
    if (url.endsWith('/brief')) return json({ text: '' })
    if (url.includes('/api/agent')) return json({ agent: { name: '小灰', state: 'idle', unread: 0, mainChatId: 'm1' }, chats: [], tasks: [] })
    if (url.includes('/api/notifications')) return json({ unread: 0, notifications: [] })
    if (url.includes('/api/pets')) return json({ pets: [] })
    if (url.includes('/api/contacts')) return json({ contacts: [], requests: [] })
    if (url.endsWith('/api/dms')) return json({ dms: [] })
    return json({ dm: { id: 'd1', taskId: 't1', peer: { userId: 'u2', name: '林', username: 'lin', image: null, humanButton: 'may' }, takeoverUntil: 0, humanAsked: false, peerTakeover: false, introSeen: true, typing: replying, typingName: replying ? '林的噜噜' : null, messages: [], mayAskHuman: true } })
  }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  replying = false
})

function page() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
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

describe('buttons of the private chat input', () => {
  it('send only, tracked; it wakes up with a sentence or an attachment', async () => {
    page()
    const send = (await screen.findByRole('button', { name: '发送' })) as HTMLButtonElement
    expect(screen.queryByRole('button', { name: '停止' })).toBeNull()
    expect(send.disabled).toBe(true)
    expect(send.getAttribute('data-track')).toBe('dm.send')
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '在吗' } })
    expect(send.disabled).toBe(false)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '' } })
    expect(send.disabled).toBe(true)
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [new File(['x'], 'a.txt')] } })
    expect(send.disabled).toBe(false)
  })

  it('while the other side is answering there is nothing to stop: send only', async () => {
    replying = true
    page()
    await screen.findAllByText(/林的噜噜 正在输入/)
    expect(screen.queryByRole('button', { name: '停止' })).toBeNull()
    expect((screen.getByRole('button', { name: '发送' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
