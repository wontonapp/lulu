// @vitest-environment jsdom
// The unread jump must not dead-end on a single failed load: it retries by
// itself and picks the jump back up when the browser is online again.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Round } from '../src/features/agents/model'
import { Conversation } from '../src/features/agents/conversation'

function matchMedia(query: string) {
  return {
    matches: query.includes('max-width: 767px'),
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  }
}

const round = (id: string, seq: number): Round => ({
  id,
  seq,
  at: `2026-12-06T00:00:0${seq}.000Z`,
  user: { id: `${id}-u`, text: `第 ${seq} 句`, attachments: [], reactions: [] },
  process: null,
  status: 'done',
  bubbles: [{ kind: 'text', text: `回答 ${seq}` }],
  tasks: [],
})

beforeEach(() => {
  window.matchMedia = matchMedia as unknown as typeof window.matchMedia
  Element.prototype.scrollTo = () => undefined
  // Stubbed as a pair: a frame the hook cancels on unmount must really stop, or it fires
  // after the environment is torn down and the whole run fails on an unhandled error.
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => setTimeout(() => run(0), 0) as unknown as number)
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  globalThis.IntersectionObserver = class {
    root = null
    rootMargin = ''
    thresholds = []
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
    takeRecords(): [] { return [] }
  } as unknown as typeof IntersectionObserver
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }))))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function conversation(rounds: Round[], loadAnchor: () => Promise<void>, anchor = 'r4', unread = 2) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = (list: Round[], wanted = anchor, count = unread) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Conversation
          name="噜噜"
          portrait={null}
          state="idle"
          clip={null}
          rounds={list}
          liveRoundId={null}
          running={false}
          ask={null}
          sideChats={[]}
          onOpenPage={() => undefined}
          onAnswer={async () => undefined}
          onStop={() => undefined}
          onSend={async () => undefined}
          firstUnreadRoundId={wanted}
          unread={count}
          onLoadUnread={loadAnchor}
        />
      </MemoryRouter>
    </QueryClientProvider>
  )
  const rendered = render(view(rounds))
  return { rerender: (list: Round[], wanted = anchor, count = unread) => rendered.rerender(view(list, wanted, count)) }
}

describe('unread jump under a failing network', () => {
  it('keeps trying by itself and jumps once the page arrives', async () => {
    const list = [round('r1', 1), round('r2', 2), round('r3', 3)]
    let app: { rerender: (list: Round[]) => void } | undefined
    const load = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(async () => {
        list.push(round('r4', 4))
        app?.rerender(list)
      })
    app = conversation(list, load)
    const pill = await screen.findByRole('button', { name: '跳到 2 条未读' })
    fireEvent.click(pill)
    await waitFor(() => expect(document.querySelector('[data-unread-divider]')).not.toBeNull(), { timeout: 3000 })
    const anchor = document.querySelector('[data-unread-anchor="r4"]')
    expect(anchor).toBeTruthy()
    expect(document.querySelector('[data-unread-divider]')!.compareDocumentPosition(anchor!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('comes back on its own when the browser is online again', async () => {
    const list = [round('r1', 1), round('r2', 2), round('r3', 3)]
    const load = vi.fn().mockRejectedValue(new Error('offline'))
    const app = conversation(list, load)
    fireEvent.click(await screen.findByRole('button', { name: '跳到 2 条未读' }))
    // Play out every automatic try until the pill stops on the error.
    await screen.findByRole('status', {}, { timeout: 8000 })
    const before = load.mock.calls.length
    load.mockImplementation(async () => {
      list.push(round('r4', 4))
      app.rerender(list)
    })
    window.dispatchEvent(new Event('online'))
    await waitFor(() => expect(load.mock.calls.length).toBeGreaterThan(before), { timeout: 3000 })
    await waitFor(() => expect(document.querySelector('[data-unread-divider]')).not.toBeNull(), { timeout: 3000 })
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('does not leave the next chat stuck on the old loading state', async () => {
    const pending = deferred()
    const load = vi.fn(() => pending.promise)
    const list = [round('r1', 1), round('r2', 2), round('r3', 3)]
    const app = conversation(list, load)
    fireEvent.click(await screen.findByRole('button', { name: '跳到 2 条未读' }))
    app.rerender([...list, round('r5', 5)], 'r5')
    const next = (await screen.findByRole('button', { name: '跳到 2 条未读' })) as HTMLButtonElement
    expect(next.disabled).toBe(false)
  })

  it('stops the retry chain after unmount', async () => {
    const pending = deferred()
    const load = vi.fn(() => pending.promise)
    const list = [round('r1', 1), round('r2', 2), round('r3', 3)]
    conversation(list, load)
    fireEvent.click(await screen.findByRole('button', { name: '跳到 2 条未读' }))
    const before = load.mock.calls.length
    cleanup()
    pending.resolve()
    await new Promise((done) => setTimeout(done, 1_500))
    expect(load.mock.calls.length).toBe(before)
  })

  it('does not stack a second page request while one is still running', async () => {
    const pending = deferred()
    const load = vi.fn()
      .mockRejectedValueOnce(new Error('offline')) // the auto load on mount
      .mockRejectedValueOnce(new Error('offline')) // the tap
      .mockImplementationOnce(() => pending.promise) // the first automatic retry
    const list = [round('r1', 1), round('r2', 2), round('r3', 3)]
    const app = conversation(list, load)
    fireEvent.click(await screen.findByRole('button', { name: '跳到 2 条未读' }))
    await new Promise((done) => setTimeout(done, 500))
    const before = load.mock.calls.length
    expect(before).toBe(3)
    window.dispatchEvent(new Event('online'))
    await new Promise((done) => setTimeout(done, 100))
    expect(load.mock.calls.length).toBe(before)
    // The running request ends without the item: the handover must run now.
    load.mockImplementationOnce(async () => {
      list.push(round('r4', 4))
      app.rerender(list)
    })
    pending.resolve()
    await waitFor(() => expect(load.mock.calls.length).toBe(4), { timeout: 3000 })
    await waitFor(() => expect(document.querySelector('[data-unread-divider]')).not.toBeNull(), { timeout: 3000 })
  })

  it('stops retrying once the boundary clears', async () => {
    const pending = deferred()
    const load = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(() => pending.promise)
    const list = [round('r1', 1), round('r2', 2), round('r3', 3)]
    const app = conversation(list, load)
    fireEvent.click(await screen.findByRole('button', { name: '跳到 2 条未读' }))
    await new Promise((done) => setTimeout(done, 500))
    const before = load.mock.calls.length
    app.rerender(list, 'r4', 0)
    pending.resolve()
    await new Promise((done) => setTimeout(done, 1_500))
    expect(load.mock.calls.length).toBe(before)
  })

  it('stops retrying once the anchor is on screen', async () => {
    const callbacks: IntersectionObserverCallback[] = []
    globalThis.IntersectionObserver = class {
      root = null
      rootMargin = ''
      thresholds = []
      constructor(readonly callback: IntersectionObserverCallback) {
        callbacks.push(callback)
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
      takeRecords(): [] { return [] }
    } as unknown as typeof IntersectionObserver
    const pending = deferred()
    const load = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(() => pending.promise)
    const list = [round('r1', 1), round('r2', 2), round('r3', 3), round('r4', 4)]
    conversation(list, load)
    fireEvent.click(await screen.findByRole('button', { name: '跳到 2 条未读' }))
    await new Promise((done) => setTimeout(done, 500))
    const before = load.mock.calls.length
    const last = callbacks.at(-1)!
    last([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
    pending.resolve()
    await new Promise((done) => setTimeout(done, 1_500))
    expect(load.mock.calls.length).toBe(before)
  })

  it('does not jump on an online event before the first tap', async () => {
    const load = vi.fn(() => deferred().promise)
    conversation([round('r1', 1), round('r2', 2), round('r3', 3)], load)
    await screen.findByRole('button', { name: '跳到 2 条未读' })
    const before = load.mock.calls.length
    window.dispatchEvent(new Event('online'))
    await new Promise((done) => setTimeout(done, 100))
    expect(load.mock.calls.length).toBe(before)
  })
})
