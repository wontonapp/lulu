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

type Props = Partial<Parameters<typeof Thread>[0]>

function mount(props: Props = {}) {
  const onSend = props.onSend ?? vi.fn(async () => undefined)
  return {
    onSend,
    ...render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TooltipProvider>
          <TaskContext.Provider value={context}>
            <Thread messages={[]} working={false} placeholder="说点什么" draftKey="side-a" {...props} onSend={onSend} />
          </TaskContext.Provider>
        </TooltipProvider>
      </QueryClientProvider>,
    ),
  }
}

const stop = () => screen.queryByRole('button', { name: '停止' }) as HTMLButtonElement | null
const send = () => screen.getByRole('button', { name: '发送' }) as HTMLButtonElement
const type = (value: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value } })
const attach = (container: HTMLElement) => fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [new File(['x'], 'a.txt')] } })

beforeEach(() => {
  URL.createObjectURL ??= () => ''
  URL.revokeObjectURL ??= () => undefined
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

describe('buttons of the side chat and task input', () => {
  it('idle: send only; it wakes up when there is something to send', () => {
    mount()
    expect(stop()).toBeNull()
    expect(send().disabled).toBe(true)
    expect(send().getAttribute('data-track')).toBe('chat.send')
    type('在吗')
    expect(send().disabled).toBe(false)
  })

  it('working and empty: stop and a send that cannot be pressed', () => {
    mount({ working: true, onStop: () => undefined })
    expect(stop()).not.toBeNull()
    expect(send().disabled).toBe(true)
  })

  it('working with a sentence: both can be pressed', () => {
    mount({ working: true, onStop: () => undefined })
    type('顺便')
    expect(stop()!.disabled).toBe(false)
    expect(send().disabled).toBe(false)
  })

  it('working but with no way to stop: no stop', () => {
    mount({ working: true })
    expect(stop()).toBeNull()
  })

  it('a second tap on stop while it is stopping does nothing', () => {
    const onStop = vi.fn(() => new Promise<void>(() => undefined))
    mount({ working: true, onStop })
    fireEvent.click(stop()!)
    fireEvent.click(stop()!)
    expect(onStop).toHaveBeenCalledTimes(1)
  })
})

describe('sending without a sentence', () => {
  it('an attachment alone can be sent', async () => {
    const { container, onSend } = mount()
    attach(container)
    expect(send().disabled).toBe(false)
    fireEvent.click(send())
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
    expect(vi.mocked(onSend).mock.calls[0]![1]).toHaveLength(1)
  })

  it('Enter sends an attachment alone', async () => {
    const { container, onSend } = mount()
    attach(container)
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
  })

  it('a picked element alone can be sent', async () => {
    const { onSend } = mount({ composerPicks: [{ key: 'a', label: '标题', onRemove: () => undefined }] })
    expect(send().disabled).toBe(false)
    fireEvent.click(send())
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
  })

  it('the file a template asks for can be sent alone', async () => {
    const { onSend } = mount({ slot: '数据表', slotFiles: [new File(['x'], 'd.csv')] })
    expect(send().disabled).toBe(false)
    fireEvent.click(send())
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
  })
})
