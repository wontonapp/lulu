// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { DmPage } from '../src/features/friends/dm-page'
import { setCacheOwner } from '../src/lib/query-cache'

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

let slowDraft = false

beforeEach(() => {
  slowDraft = false
  setCacheOwner('u1')
  sessionStorage.clear()
  URL.createObjectURL ??= () => ''
  URL.revokeObjectURL ??= () => undefined
  window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  Element.prototype.scrollTo = (() => undefined) as Element['scrollTo']
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
    if (init?.method === 'POST' && url.endsWith('/draft')) {
      if (url.includes('/t1/') && slowDraft) await new Promise((resolve) => setTimeout(resolve, 250))
      return json({ text: '拟好的一句' })
    }
    if (url.endsWith('/notes')) return json({ pinned: [], memories: [] })
    if (url.endsWith('/brief')) return json({ text: '' })
    if (url.includes('/api/auth/me')) return json({ user: { id: 'u1' } })
    const id = /\/api\/dms\/([^/?]+)/.exec(url)?.[1]
    if (id && !url.endsWith('/api/dms')) {
      // The second chat answers slowly, like one that was never opened.
      if (id === 't2') await new Promise((resolve) => setTimeout(resolve, 150))
      return json({ dm: { id: `d-${id}`, taskId: id, peer: { userId: `p-${id}`, name: id === 't1' ? '林' : '周', username: id, image: null, humanButton: 'may' }, takeoverUntil: Date.now() + 3_600_000, humanAsked: false, peerTakeover: false, introSeen: true, typing: false, typingName: null, messages: [], mayAskHuman: true } })
    }
    return json({ contacts: [], requests: [], dms: [], unread: 0, notifications: [], pets: [], agent: { name: '小灰', state: 'idle', unread: 0, mainChatId: 'm1' }, chats: [], tasks: [] })
  }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function Go({ to, name }: { to: string; name: string }) {
  const navigate = useNavigate()
  return <button type="button" onClick={() => navigate(to)}>{name}</button>
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('moving between private chats', () => {
  it('typing, an attachment and a drafted line stay with their own chat', async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/dm/t1']}>
          <TooltipProvider>
            <Go to="/dm/t2" name="去周" />
            <Go to="/dm/t1" name="回林" />
            <Routes>
              <Route path="/dm/:taskId" element={<DmPage />} />
            </Routes>
          </TooltipProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const box = async () => (await screen.findByRole('textbox')) as HTMLTextAreaElement
    fireEvent.change(await box(), { target: { value: '先写一半' } })
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [new File(['x'], 'a.txt')] } })
    fireEvent.click(await screen.findByRole('button', { name: /拟一句/ }))
    await waitFor(async () => expect((await box()).value).toBe('拟好的一句'))
    expect(screen.getByRole('button', { name: /移除 a\.txt/ })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '去周' }))
    await wait(400)
    const other = await box()
    expect(other.value).toBe('')
    expect(screen.queryByRole('button', { name: /移除/ })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '回林' }))
    await waitFor(async () => expect((await box()).value).toBe('拟好的一句'))
  })

  it('a drafted line that arrives after leaving the chat does not overwrite what is in it now', async () => {
    slowDraft = true
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/dm/t1']}>
          <TooltipProvider>
            <Go to="/dm/t2" name="去周" />
            <Go to="/dm/t1" name="回林" />
            <Routes>
              <Route path="/dm/:taskId" element={<DmPage />} />
            </Routes>
          </TooltipProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const box = async () => (await screen.findByRole('textbox')) as HTMLTextAreaElement
    fireEvent.change(await box(), { target: { value: '甲的草稿' } })
    await wait(100)
    fireEvent.click(await screen.findByRole('button', { name: /拟一句/ }))
    fireEvent.click(screen.getByRole('button', { name: '去周' }))
    await wait(500)
    fireEvent.click(screen.getByRole('button', { name: '回林' }))
    await wait(300)
    expect((await box()).value).toBe('甲的草稿')
  })
})
