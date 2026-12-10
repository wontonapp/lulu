// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { Conversation } from '../src/features/agents/conversation'
import type { AgentState, Ask } from '../src/features/agents/model'
import { CHAT_HINTS } from '../src/features/chat/composer-actions'

function mount(props: { running?: boolean; state?: AgentState; ask?: Ask | null; onStop?: () => Promise<void> | void; onSend?: () => Promise<void> } = {}) {
  const onSend = props.onSend ?? vi.fn(async () => undefined)
  return {
    onSend,
    ...render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TooltipProvider>
          <MemoryRouter>
            <Conversation
              name="小白"
              portrait={null}
              state={props.state ?? (props.running ? 'working' : 'idle')}
              clip={null}
              rounds={[]}
              liveRoundId={null}
              running={props.running ?? false}
              ask={props.ask ?? null}
              sideChats={[]}
              onOpenPage={() => undefined}
              onAnswer={async () => undefined}
              onStop={props.onStop ?? (() => undefined)}
              onSend={onSend}
              draft={null}
              suggestContext={{ chatId: 't1', chatKind: 'main', projectId: null }}
              suggestionProviders={[]}
            />
          </MemoryRouter>
        </TooltipProvider>
      </QueryClientProvider>,
    ),
  }
}

const stop = () => screen.queryByRole('button', { name: '停止' }) as HTMLButtonElement | null
const send = () => screen.getByRole('button', { name: '发送' }) as HTMLButtonElement
/** Which of stop and send the input shows: one place, one of the two. */
const shown = () => ['停止', '发送'].filter((name) => screen.queryByRole('button', { name }) !== null)
const box = () => screen.getByRole('textbox') as HTMLTextAreaElement

beforeEach(() => {
  sessionStorage.clear()
  URL.createObjectURL ??= () => ''
  URL.revokeObjectURL ??= () => undefined
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  Element.prototype.scrollTo = (() => undefined) as Element['scrollTo']
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('buttons of the main chat input', () => {
  it('idle: send only, tracked, and it wakes up with text', () => {
    mount()
    expect(shown()).toEqual(['发送'])
    expect(send().disabled).toBe(true)
    expect(send().getAttribute('data-track')).toBe('chat.send')
    fireEvent.change(box(), { target: { value: '在吗' } })
    expect(send().disabled).toBe(false)
  })

  it('working and empty: stop in the place of send', () => {
    mount({ running: true })
    expect(shown()).toEqual(['停止'])
    expect(stop()!.disabled).toBe(false)
  })

  it('working: a typed character turns stop into send, and emptying the box turns it back', () => {
    mount({ running: true })
    fireEvent.change(box(), { target: { value: '顺' } })
    expect(shown()).toEqual(['发送'])
    expect(send().disabled).toBe(false)
    fireEvent.change(box(), { target: { value: '' } })
    expect(shown()).toEqual(['停止'])
  })

  it('waiting for an answer is not work: send only, with or without text', () => {
    mount({ state: 'waiting', ask: { questionId: 'q1', question: '用哪个日历？' } })
    expect(shown()).toEqual(['发送'])
    fireEvent.change(screen.getAllByRole('textbox').at(-1)!, { target: { value: '工作的' } })
    expect(shown()).toEqual(['发送'])
  })

  it('asks for the answer only when this chat has a question open', () => {
    // A side chat waiting on the user turns the account state to waiting; the main chat has nothing to answer.
    mount({ state: 'waiting' })
    expect(box().placeholder).toBe(CHAT_HINTS.idle)
    cleanup()
    mount({ state: 'waiting', ask: { questionId: 'q1', question: '用哪个日历？' } })
    // The question card brings its own answer box; the chat input is the last one.
    expect((screen.getAllByRole('textbox').at(-1) as HTMLTextAreaElement).placeholder).toBe(CHAT_HINTS.asking)
  })

  it('a second tap on stop while it is stopping does nothing, and the place stays a stop', () => {
    const onStop = vi.fn(() => new Promise<void>(() => undefined))
    mount({ running: true, onStop })
    fireEvent.click(stop()!)
    fireEvent.click(stop()!)
    expect(onStop).toHaveBeenCalledTimes(1)
    expect(shown()).toEqual(['停止'])
    expect(stop()!.disabled).toBe(true)
  })

  it('a line sent while working keeps send in its place until the line is out, then stop comes back', async () => {
    let out = (): void => undefined
    mount({ running: true, onSend: vi.fn(() => new Promise<void>((resolve) => { out = resolve })) })
    fireEvent.change(box(), { target: { value: '顺便看下日历' } })
    fireEvent.click(send())
    await waitFor(() => expect(box().value).toBe(''))
    expect(shown()).toEqual(['发送'])
    expect(send().disabled).toBe(true)
    out()
    await waitFor(() => expect(shown()).toEqual(['停止']))
  })

  it('Enter while the last line is still going out does not send a second one', async () => {
    const { onSend } = mount({ onSend: vi.fn(() => new Promise<void>(() => undefined)) })
    fireEvent.change(box(), { target: { value: '第一句' } })
    fireEvent.keyDown(box(), { key: 'Enter' })
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
    fireEvent.change(box(), { target: { value: '第二句' } })
    fireEvent.keyDown(box(), { key: 'Enter' })
    fireEvent.keyDown(box(), { key: 'Enter' })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(onSend).toHaveBeenCalledTimes(1)
  })
})
