// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Toaster } from '../src/components/ui/sonner'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { Conversation } from '../src/features/agents/conversation'
import { looksLikeFileNames } from '../src/features/chat/attach-files'
import type { Round } from '../src/features/agents/model'
import { formatDuration } from '../src/lib/format'
import { ThemeProvider } from '../src/lib/theme'

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

beforeEach(() => {
  sessionStorage.clear()
  Element.prototype.scrollTo = (() => undefined) as Element['scrollTo']
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
    if (url.endsWith('/api/agent/chats')) return Promise.resolve(json({ chat: { id: 'new-1' } }))
    if (url.endsWith('/api/notifications?limit=50')) return Promise.resolve(json({ unread: 0, notifications: [] }))
    if (url.endsWith('/api/pets')) return Promise.resolve(json({ pets: [] }))
    if (url.includes('/api/agent')) return Promise.resolve(json({ agent: { name: '三花', state: 'working', unread: 0 }, chats: [], tasks: [] }))
    return Promise.resolve(json({}))
  }))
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

function mount(options: { running?: boolean; startedAt?: string; onStop?: () => void; onNewSideChat?: () => Promise<void>; quotaText?: string | null; onOpenStatus?: () => void; rounds?: Round[]; taskId?: string | null; onSend?: () => Promise<void> } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <Toaster />
        <MemoryRouter>
          <TooltipProvider>
            <Conversation
              name="三花"
              taskId={options.taskId === undefined ? 'task-1' : options.taskId}
              portrait="/p.png"
              state={options.running ? 'working' : 'idle'}
              running={options.running ?? false}
              clip={null}
              rounds={options.rounds ?? []}
              liveRoundId={null}
              ask={null}
              sideChats={[]}
              {...(options.startedAt ? { startedAt: options.startedAt } : {})}
              {...(options.quotaText ? { quotaText: options.quotaText } : {})}
              onNewSideChat={options.onNewSideChat ?? (async () => undefined)}
              {...(options.onOpenStatus ? { onOpenStatus: options.onOpenStatus } : {})}
              onOpenPage={() => undefined}
              onAnswer={async () => undefined}
              onStop={options.onStop ?? (() => undefined)}
              onSend={options.onSend ?? (async () => undefined)}
              empty={<p>空</p>}
            />
          </TooltipProvider>
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

describe('the phone conversation header', () => {
  it('keeps only the avatar and the status, without the navigation button or top actions', async () => {
    mount()
    expect(await screen.findByRole('button', { name: '三花' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '打开导航' })).toBeNull()
    expect(screen.queryByRole('link', { name: '通讯录' })).toBeNull()
    expect(screen.queryByRole('link', { name: '设置' })).toBeNull()
  })

  it('opens the avatar menu with one task entry', async () => {
    mount()
    const avatar = await screen.findByRole('button', { name: '三花' })
    fireEvent.pointerDown(avatar, { button: 0, pointerType: 'mouse' })
    fireEvent.click(avatar)
    expect((await screen.findByRole('link', { name: /任务/ })).getAttribute('href')).toBe('/tasks')
    expect(screen.getByRole('link', { name: '反馈' }).getAttribute('href')).toBe('/feedback')
    expect(screen.queryByRole('link', { name: '记忆' })).toBeNull()
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.queryByRole('link', { name: '设置' })).toBeNull()
  })


  it('keeps stop beside send while working, and send only wakes up with text', async () => {
    const stop = vi.fn()
    mount({ running: true, onStop: stop })
    const button = await screen.findByRole('button', { name: '停止' })
    fireEvent.click(button)
    expect(stop).toHaveBeenCalled()
    expect((screen.getByRole('button', { name: '发送' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '再改一下' } })
    expect(screen.queryByRole('button', { name: '停止' })).not.toBeNull()
    expect((screen.getByRole('button', { name: '发送' }) as HTMLButtonElement).disabled).toBe(false)
  })


  describe('when the room for the messages changes (keyboard down, tab bar back, a taller input)', () => {
    const text = (id: string): import('../src/features/agents/model').Round => ({ id, seq: 1, user: null, process: null, status: 'done', bubbles: [{ kind: 'text', text: `line ${id}` }], tasks: [] })
    /** The list as a 1000 px tall talk seen through a window of `room` px. */
    function measured(room: { height: number }) {
      // A list in a box of its own is the computer's; a phone's scrolls the page (page-scroll.test.tsx).
      const media = window.matchMedia
      window.matchMedia = ((query: string) => ({ ...media(query), matches: false })) as typeof window.matchMedia
      const resized: (() => void)[] = []
      const watching = { now: 0 }
      vi.stubGlobal('ResizeObserver', class {
        #on = false
        constructor(private readonly run: () => void) {}
        observe(target: Element): void {
          if (!target.matches('[data-conversation]') || this.#on) return
          this.#on = true
          watching.now += 1
          resized.push(() => { if (this.#on) this.run() })
        }
        unobserve(): void {}
        disconnect(): void { if (this.#on) watching.now -= 1; this.#on = false }
      })
      mount({ rounds: [text('a'), text('b'), text('c')] })
      const list = document.querySelector('[data-conversation]') as HTMLElement
      let top = 0
      Object.defineProperty(list, 'scrollHeight', { configurable: true, get: () => 1000 })
      Object.defineProperty(list, 'clientHeight', { configurable: true, get: () => room.height })
      // A real list cannot be scrolled past its end.
      Object.defineProperty(list, 'scrollTop', { configurable: true, get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, 1000 - room.height)) } })
      const to = (value: number): void => { list.scrollTop = value; fireEvent.scroll(list) }
      const gap = (): number => 1000 - list.scrollTop - room.height
      const observed = (): void => act(() => resized.forEach((run) => run()))
      return {
        list, to, gap, watching, observed,
        resize: (height: number) => { room.height = height; observed() },
        /** The box changes and the browser tells no one yet. */
        squeeze: (height: number) => { room.height = height },
        /** The scroll event a programmatic write queued, arriving a frame later. */
        lateScroll: () => fireEvent.scroll(list),
      }
    }

    it('stays on the newest line when the reader was on it', async () => {
      const room = { height: 300 }
      const view = measured(room)
      view.to(700)
      expect(view.gap()).toBe(0)
      // Keyboard down: the list gets the keyboard's room back, then gives some to the tab bar.
      view.resize(640)
      expect(view.gap()).toBe(0)
      view.resize(580)
      expect(view.gap()).toBe(0)
      // And up again.
      view.resize(300)
      expect(view.gap()).toBe(0)
    })

    it('leaves the reader where they were when they had scrolled up', async () => {
      const room = { height: 300 }
      const view = measured(room)
      view.to(200)
      view.resize(580)
      expect(view.list.scrollTop).toBe(200)
      view.resize(300)
      expect(view.list.scrollTop).toBe(200)
    })

    it('stays on the newest line when the scroll event of its own correction arrives after the next change', async () => {
      const room = { height: 300 }
      const view = measured(room)
      view.to(700)
      // Keyboard down: the list is put on its last line, which queues a scroll event.
      view.resize(640)
      // Before that event is delivered the tab bar is back and the box is shorter;
      // the browser delivers the event first and reports the resize after it.
      view.squeeze(580)
      view.lateScroll()
      view.observed()
      expect(view.gap()).toBe(0)
      // The same on the way up, the keyboard arriving over several frames.
      view.squeeze(450)
      view.lateScroll()
      view.observed()
      view.squeeze(300)
      view.lateScroll()
      view.observed()
      expect(view.gap()).toBe(0)
    })

    it('does not pull a reader who was a little way up down to the newest line when the keyboard closes', async () => {
      const room = { height: 300 }
      const view = measured(room)
      view.to(700)
      view.list.dispatchEvent(new WheelEvent('wheel', { bubbles: true }))
      view.to(400)
      // The taller box cannot hold that offset: the browser lands them on the last line.
      view.squeeze(640)
      view.list.scrollTop = 400
      view.lateScroll()
      view.observed()
      const landed = view.list.scrollTop
      expect(landed).toBeLessThanOrEqual(360)
      view.resize(580)
      expect(view.list.scrollTop).toBe(landed)
    })

    it('stops watching the list once the conversation is gone', async () => {
      const view = measured({ height: 300 })
      expect(view.watching.now).toBeGreaterThan(0)
      cleanup()
      expect(view.watching.now).toBe(0)
    })
  })

  it('keeps the status clickable', async () => {
    const onOpenStatus = vi.fn()
    mount({ onOpenStatus })
    const [avatar, status] = await screen.findAllByRole('button', { name: '三花' })
    expect(avatar).toBeTruthy()
    fireEvent.click(status!)
    expect(onOpenStatus).toHaveBeenCalled()
  })

  it('keeps the status readable and tappable after scrolling', async () => {
    const onOpenStatus = vi.fn()
    mount({ running: true, onOpenStatus })
    await screen.findByText('在干活')
    const list = document.querySelector('[data-conversation]') as HTMLElement
    Object.defineProperty(list, 'scrollTop', { configurable: true, value: 100 })
    fireEvent.scroll(list)
    fireEvent.click(screen.getByText('在干活'))
    expect(onOpenStatus).toHaveBeenCalledTimes(1)
  })

  it('keeps the name when the latest round failed and the pet is idle', async () => {
    mount({ onOpenStatus: () => undefined, rounds: [{ id: 'r1', seq: 1, user: null, process: null, status: 'failed', category: 'tool_failed', bubbles: [], tasks: [] }] })
    const [, status] = await screen.findAllByRole('button', { name: '三花' })
    expect(status?.textContent?.trim()).toBe('三花')
  })

  it('shows the quota text in the status', async () => {
    mount({ quotaText: '到了用量上限，10 点恢复' })
    expect(await screen.findByText('到了用量上限，10 点恢复')).toBeTruthy()
  })
})

it('turns an image dropped anywhere into an attachment and prevents navigation', async () => {
  mount()
  const transfer = { files: [new File([new Uint8Array([1])], 'dropped.png', { type: 'image/png' })], types: ['Files'], dropEffect: 'none' }
  const over = new Event('dragover', { bubbles: true, cancelable: true })
  Object.defineProperty(over, 'dataTransfer', { value: transfer })
  document.body.dispatchEvent(over)
  expect(over.defaultPrevented).toBe(true)
  const drop = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(drop, 'dataTransfer', { value: transfer })
  document.body.dispatchEvent(drop)
  expect(drop.defaultPrevented).toBe(true)
  expect(await screen.findByRole('group', { name: /dropped\.png/ })).toBeTruthy()
  expect(screen.queryByRole('checkbox')).toBeNull()
})

it('turns a pasted screenshot into an attachment', async () => {
  mount()
  const data = { files: [new File([new Uint8Array([2])], 'pasted.png', { type: 'image/png' })], types: ['Files'], getData: () => '' }
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: data })
  screen.getByPlaceholderText('说点什么').dispatchEvent(event)
  expect(event.defaultPrevented).toBe(true)
  expect(await screen.findByRole('group', { name: /pasted\.png/ })).toBeTruthy()
})

it('asks for a drag when the clipboard only has a file name', async () => {
  mount()
  const before = toast.getHistory().length
  const data = { files: [], types: ['text/plain'], getData: (type: string) => type === 'text/plain' ? 'photo.png' : '' }
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: data })
  screen.getByPlaceholderText('说点什么').dispatchEvent(event)
  await waitFor(() => expect(toast.getHistory().length).toBeGreaterThan(before))
})

it.each([
  '截屏2026-12-09 13.14.00.png',
  '截屏 2026-12-09 14.30.00.png',
  'Screenshot 2026-12-09 at 13.14.00.png',
  'photo (1).png',
])('warns for a pasted screenshot-style file name: %s', async (text) => {
  mount()
  const before = toast.getHistory().length
  const data = { files: [], types: ['text/plain'], getData: () => text }
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: data })
  screen.getByPlaceholderText('说点什么').dispatchEvent(event)
  await waitFor(() => expect(toast.getHistory().length).toBeGreaterThan(before))
})

it('does not warn for a bare suffix', async () => {
  mount()
  const before = toast.getHistory().length
  const data = { files: [], types: ['text/plain'], getData: () => '.png' }
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: data })
  screen.getByPlaceholderText('说点什么').dispatchEvent(event)
  expect(event.defaultPrevented).toBe(false)
  expect(toast.getHistory().length).toBe(before)
})

it('finds an image in clipboard items when files is empty', async () => {
  mount()
  const file = new File([new Uint8Array([1])], 'item.heic', { type: '' })
  const data = { files: [], types: ['Files'], items: [{ kind: 'file', getAsFile: () => file }] }
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: data })
  screen.getByPlaceholderText('说点什么').dispatchEvent(event)
  expect(event.defaultPrevented).toBe(true)
  expect(await screen.findByRole('group', { name: /item\.heic/ })).toBeTruthy()
})

it.each([
  'https://example.com/a/cat.png',
  'docs/arch.png',
  '帮我看下这张图 photo.png',
  'Screenshotfoo extra.png',
])('does not warn for pasted text: %s', async (text) => {
  expect(looksLikeFileNames({ types: ['text/plain'], getData: () => text } as unknown as DataTransfer)).toBe(false)
  mount()
  const before = toast.getHistory().length
  const data = { files: [], types: ['text/plain'], getData: () => text }
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: data })
  screen.getByPlaceholderText('说点什么').dispatchEvent(event)
  expect(event.defaultPrevented).toBe(false)
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(toast.getHistory().length).toBe(before)
})

it('stops intercepting window drags after the conversation closes', () => {
  const { unmount } = mount()
  unmount()
  const transfer = { files: [new File([new Uint8Array([1])], 'late.png', { type: 'image/png' })], types: ['Files'] }
  const event = new Event('dragover', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: transfer })
  window.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(false)
})

it('does not attach a non-image and still prevents navigation', async () => {
  mount()
  const before = toast.getHistory().length
  const transfer = { files: [new File(['pdf'], 'doc.pdf', { type: 'application/pdf' })], types: ['Files'] }
  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: transfer })
  document.body.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(true)
  await waitFor(() => expect(toast.getHistory().length).toBeGreaterThan(before))
  expect(screen.queryByRole('group', { name: /doc\.pdf/ })).toBeNull()
})

it('accepts a HEIC file whose MIME type is empty', async () => {
  mount()
  const transfer = { files: [new File([new Uint8Array([1])], 'photo.heic', { type: '' })], types: ['Files'] }
  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: transfer })
  document.body.dispatchEvent(event)
  expect(await screen.findByRole('group', { name: /photo\.heic/ })).toBeTruthy()
})

it('puts the stamp on an image-only user message without an empty bubble or name', () => {
  const at = '2026-12-09T10:00:00.000Z'
  mount({ rounds: [{ id: 'r1', at, user: { id: 'm1', text: '', attachments: ['uploads/a.png'], reactions: [], at }, process: null, status: 'done', bubbles: [], tasks: [] }] })
  const image = document.querySelector('[data-image-message]') as HTMLElement
  expect(image).toBeTruthy()
  expect(image.querySelector('time')?.textContent).toBeTruthy()
  expect(image.textContent).not.toContain('a.png')
  expect(image.querySelector('[data-bubble]')).toBeNull()
})

it('groups two images in the same image message', () => {
  const at = '2026-12-09T10:00:00.000Z'
  mount({ rounds: [{ id: 'r1', at, user: { id: 'm1', text: '', attachments: ['uploads/a.png', 'uploads/b.png'], reactions: [], at }, process: null, status: 'done', bubbles: [], tasks: [] }] })
  expect(document.querySelectorAll('[data-image-message] button')).toHaveLength(2)
})

it('keeps the text bubble for a mixed text and image message', () => {
  const at = '2026-12-09T10:00:00.000Z'
  mount({ rounds: [{ id: 'r1', at, user: { id: 'm1', text: '看看这个', attachments: ['uploads/a.png'], reactions: [], at }, process: null, status: 'done', bubbles: [], tasks: [] }] })
  expect(document.querySelector('[data-image-message]')).toBeNull()
  expect(screen.getByText('看看这个')).toBeTruthy()
})

it('treats whitespace as blank for a pure picture', () => {
  const at = '2026-12-09T10:00:00.000Z'
  mount({ rounds: [{ id: 'r1', at, user: { id: 'm1', text: '  \n', attachments: ['uploads/a.png'], reactions: [], at }, process: null, status: 'done', bubbles: [], tasks: [] }] })
  expect(document.querySelector('[data-image-message]')).toBeTruthy()
})

it('keeps the bubble when a PDF rides with a picture', () => {
  const at = '2026-12-09T10:00:00.000Z'
  mount({ rounds: [{ id: 'r1', at, user: { id: 'm1', text: '', attachments: ['uploads/a.png', 'uploads/a.pdf'], reactions: [], at }, process: null, status: 'done', bubbles: [], tasks: [] }] })
  expect(document.querySelector('[data-image-message]')).toBeNull()
  expect(document.querySelector('[data-bubble]')).toBeTruthy()
})

it('keeps the picture stamp when no task id is available', () => {
  const at = '2026-12-09T10:00:00.000Z'
  mount({ taskId: null, rounds: [{ id: 'r1', at, user: { id: 'm1', text: '', attachments: ['uploads/a.png'], reactions: [], at }, process: null, status: 'done', bubbles: [], tasks: [] }] })
  const image = document.querySelector('[data-image-message]') as HTMLElement
  expect(image.querySelector('time')).toBeTruthy()
  expect(image.textContent).not.toContain('a.png')
})

it('opens a full-size picture from the image message', async () => {
  const at = '2026-12-09T10:00:00.000Z'
  mount({ rounds: [{ id: 'r1', at, user: { id: 'm1', text: '', attachments: ['uploads/a.png'], reactions: [], at }, process: null, status: 'done', bubbles: [], tasks: [] }] })
  fireEvent.click(document.querySelector('[data-image-message] button')!)
  expect(await screen.findByRole('dialog')).toBeTruthy()
})

it('shows one failure action for a picture and can retry then delete it', async () => {
  const send = vi.fn(async () => { throw new Error('断网') })
  mount({ onSend: send })
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['x'], 'p.png', { type: 'image/png' })] } })
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
  const warning = await screen.findByRole('button', { name: '没发出去' })
  expect(document.querySelectorAll('[data-pending] [aria-label="没发出去"]')).toHaveLength(1)
  expect(document.querySelector('[data-pending] [data-bubble]')).toBeNull()
  fireEvent.pointerDown(warning, { button: 0, ctrlKey: false })
  fireEvent.click(await screen.findByText('重新发送'))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
  fireEvent.pointerDown(await screen.findByRole('button', { name: '没发出去' }), { button: 0, ctrlKey: false })
  fireEvent.click(await screen.findByText('删除'))
  await waitFor(() => expect(document.querySelector('[data-pending]')).toBeNull())
})
