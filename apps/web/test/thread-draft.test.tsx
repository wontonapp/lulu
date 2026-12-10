// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { Thread } from '../src/features/chat/thread'
import { TaskContext, type TaskContextValue } from '../src/features/chat/task-context'
import { EMPTY_VIEW } from '../src/lib/task-view'

const context = {
  taskId: 't1',
  view: EMPTY_VIEW,
  replaying: false,
  running: false,
  projectId: null,
  canSaveToProject: false,
  openSurface: () => undefined,
  answer: async () => undefined,
  mintPreview: async () => false,
  saveToProject: async () => undefined,
  toMain: async () => undefined,
  canToMain: false,
  retryDelivery: async () => undefined,
  install: async () => 'ok',
  pet: null,
} as TaskContextValue

function mount(draftKey: string, draft: { text: string; seq: number } | null = null, send = vi.fn(async () => undefined)) {
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <TooltipProvider>
    <TaskContext.Provider value={context}>
      <Thread messages={[]} working={false} placeholder="说点什么" onSend={send} draftKey={draftKey} draft={draft} />
    </TaskContext.Provider>
    </TooltipProvider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(JSON.stringify({ user: { id: 'u1', username: 'u1', role: 'member' } }), { status: 200, headers: { 'content-type': 'application/json' } }))))
  window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
})

afterEach(() => {
  cleanup()
  sessionStorage.clear()
  vi.unstubAllGlobals()
})

describe('the composer draft on a reused thread', () => {
  it('keeps the sending mark on an optimistic bubble', async () => {
    render(mount('side-a', null, vi.fn(() => new Promise(() => undefined))))
    const box = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: '慢慢发' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await screen.findByLabelText('发送中')
  })

  it('swaps drafts between side chats and clears for one without one', async () => {
    sessionStorage.setItem('atelier.draft.u1.side-a', '甲的草稿')
    sessionStorage.setItem('atelier.draft.u1.side-b', '乙的草稿')
    const view = render(mount('side-a'))
    const box = screen.getByRole('textbox') as HTMLTextAreaElement
    await waitFor(() => expect(box.value).toBe('甲的草稿'))
    view.rerender(mount('side-b'))
    await waitFor(() => expect(box.value).toBe('乙的草稿'))
    view.rerender(mount('side-c'))
    await waitFor(() => expect(box.value).toBe(''))
  })

  it('fills and focuses the box from a chip draft', async () => {
    const view = render(mount('side-a'))
    const box = screen.getByRole('textbox') as HTMLTextAreaElement
    view.rerender(mount('side-a', { text: '帮我整理成周报', seq: 7 }))
    await waitFor(() => expect(box.value).toBe('帮我整理成周报'))
    await waitFor(() => expect(document.activeElement).toBe(box))
  })
})

describe('a picture on its way from a task thread', () => {
  it('fails without an empty bubble and offers one retry', async () => {
    const send = vi.fn(async () => { throw new Error('断网') })
    render(mount('side-fail', null, send))
    fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['x'], 'p.png', { type: 'image/png' })] } })
    const button = await screen.findByRole('button', { name: '发送' }) as HTMLButtonElement
    await waitFor(() => expect(button.disabled).toBe(false))
    fireEvent.click(button)
    await waitFor(() => expect(document.querySelector('[data-pending]')).toBeTruthy())
    await screen.findByRole('button', { name: '没发出去' })
    expect(document.querySelectorAll('[data-pending] [aria-label="没发出去"]')).toHaveLength(1)
    expect(document.querySelector('[data-pending] [data-bubble]')).toBeNull()
    fireEvent.pointerDown(screen.getByRole('button', { name: '没发出去' }), { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByText('重新发送'))
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    fireEvent.pointerDown(await screen.findByRole('button', { name: '没发出去' }), { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByText('删除'))
    await waitFor(() => expect(document.querySelector('[data-pending]')).toBeNull())
  })
})
