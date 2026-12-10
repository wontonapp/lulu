// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { toast } from 'sonner'

import { DmPage } from '../src/features/friends/dm-page'
import { setCacheOwner } from '../src/lib/query-cache'

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
const posts = vi.fn()
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }), Toaster: () => null }))

function media(mobile: boolean, coarse = false): void {
  window.matchMedia = ((query: string) => ({ matches: (mobile && query.includes('max-width')) || (coarse && query.includes('coarse')), media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
}

beforeEach(() => {
  setCacheOwner('u1')
  sessionStorage.clear()
  posts.mockReset()
  URL.createObjectURL ??= () => ''
  URL.revokeObjectURL ??= () => undefined
  Element.prototype.scrollTo = (() => undefined) as Element['scrollTo']
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
    if (init?.method === 'POST' && url.endsWith('/api/dms/t1/messages')) {
      posts(JSON.parse(String(init.body)))
      return json({ messageId: 'm1' })
    }
    if (url.endsWith('/notes')) return json({ pinned: [], memories: [] })
    if (url.endsWith('/brief')) return json({ text: '' })
    if (url.includes('/api/auth/me')) return json({ user: { id: 'u1' } })
    if (url.includes('/api/agent')) return json({ agent: { name: '小灰', state: 'idle', unread: 0, mainChatId: 'm1' }, chats: [], tasks: [] })
    if (url.includes('/api/notifications')) return json({ unread: 0, notifications: [] })
    if (url.includes('/api/pets')) return json({ pets: [] })
    if (url.includes('/api/contacts')) return json({ contacts: [], requests: [] })
    if (url.endsWith('/api/dms')) return json({ dms: [] })
    return json({ dm: { id: 'd1', taskId: 't1', peer: { userId: 'u2', name: '林', username: 'lin', image: null, humanButton: 'may' }, takeoverUntil: 0, humanAsked: false, peerTakeover: false, introSeen: true, typing: false, typingName: null, messages: [], mayAskHuman: true } })
  }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function tree() {
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/dm/t1']}>
        <TooltipProvider>
          <Routes>
            <Route path="/dm/:taskId" element={<DmPage />} />
          </Routes>
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

const input = async () => (await screen.findByRole('textbox')) as HTMLTextAreaElement
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('private chat input', () => {
  it('the Enter that confirms an input-method word does not send, a later one does', async () => {
    media(false)
    render(tree())
    const box = await input()
    fireEvent.change(box, { target: { value: '你好' } })
    // Safari reports the end of the composition before the Enter that committed it.
    fireEvent.compositionStart(box)
    fireEvent.compositionEnd(box)
    fireEvent.keyDown(box, { key: 'Enter' })
    await wait(30)
    expect(posts).not.toHaveBeenCalled()
    await wait(80)
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(posts).toHaveBeenCalledTimes(1))
  })

  it('two Enters in a row send the line once', async () => {
    media(false)
    render(tree())
    const box = await input()
    fireEvent.change(box, { target: { value: '在吗' } })
    // Both land before React has re-rendered, so only the lock can stop the second.
    act(() => {
      for (let i = 0; i < 2; i += 1) box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    await waitFor(() => expect(posts).toHaveBeenCalledTimes(1))
    await wait(50)
    expect(posts).toHaveBeenCalledTimes(1)
  })

  it('on a computer the box has the cursor when the page opens; on a phone it does not', async () => {
    media(false)
    const desktop = render(tree())
    const box = await input()
    await waitFor(() => expect(document.activeElement).toBe(box))
    desktop.unmount()
    media(true)
    render(tree())
    const phone = await input()
    await wait(30)
    expect(document.activeElement).not.toBe(phone)
  })

  it('an unsent line is still there after leaving and coming back', async () => {
    media(false)
    const first = render(tree())
    fireEvent.change(await input(), { target: { value: '晚点回你' } })
    first.unmount()
    render(tree())
    await waitFor(async () => expect((await input()).value).toBe('晚点回你'))
  })

  it('a touch screen of any width does not get the cursor', async () => {
    media(false, true)
    render(tree())
    const box = await input()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(document.activeElement).not.toBe(box)
  })

  it('files picked in two rounds are all attached, up to a limit with one notice', async () => {
    media(false)
    vi.mocked(toast).mockClear()
    // Development runs state updaters twice; a notice must not ride on one.
    render(<StrictMode>{tree()}</StrictMode>)
    await input()
    const picker = document.querySelector('input[type="file"]')!
    const files = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => new File(['x'], `f${from + i}.txt`))
    fireEvent.change(picker, { target: { files: files(0, 2) } })
    fireEvent.change(picker, { target: { files: files(2, 4) } })
    await waitFor(() => expect(screen.getAllByRole('button', { name: /^移除/ })).toHaveLength(4))
    expect(toast).not.toHaveBeenCalled()
    fireEvent.change(picker, { target: { files: files(4, 20) } })
    await waitFor(() => expect(screen.getAllByRole('button', { name: /^移除/ })).toHaveLength(10))
    expect(toast).toHaveBeenCalledTimes(1)
  })

  it('a touch screen that reports touch points but no pointer kind gets no cursor, a touch laptop with a mouse does', async () => {
    const points = Object.getOwnPropertyDescriptor(Navigator.prototype, 'maxTouchPoints')
    Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 5 })
    try {
      media(false)
      const tablet = render(tree())
      const box = await input()
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(document.activeElement).not.toBe(box)
      tablet.unmount()

      window.matchMedia = ((query: string) => ({ matches: query.includes('pointer: fine'), media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
      render(tree())
      const laptop = await input()
      await waitFor(() => expect(document.activeElement).toBe(laptop))
    } finally {
      delete (navigator as unknown as Record<string, unknown>).maxTouchPoints
      if (points) Object.defineProperty(Navigator.prototype, 'maxTouchPoints', points)
    }
  })
})
