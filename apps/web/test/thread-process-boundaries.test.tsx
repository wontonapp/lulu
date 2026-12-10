// @vitest-environment jsdom
import type { ThreadMessageLike } from '@assistant-ui/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { TaskContext, type TaskContextValue } from '../src/features/chat/task-context'
import { Thread } from '../src/features/chat/thread'
import { foldEvents, type TaskView, type WireEvent } from '../src/lib/task-view'
import { toThreadMessages } from '../src/lib/thread-messages'

function buildEvents(taskId: string, items: Array<[string, Record<string, unknown>]>): WireEvent[] {
  return items.map(([kind, payload], index) => ({
    seq: index + 1,
    ts: new Date(Date.UTC(2026, 11, 7, 9, 0, index + 1)).toISOString(),
    kind,
    payload: { taskId, ...payload },
  }))
}

function makeTaskContext(view: TaskView, running: boolean, taskId: string): TaskContextValue {
  return {
    taskId,
    view,
    replaying: false,
    running,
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
}

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ user: { id: 'u1', username: 'u1', role: 'member' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    ),
  )
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('thread process boundary rules', () => {
  it('does not flash a summary card while live when task_finish follows existing answer text without trailing text', () => {
    const withTextBeforeFinish = foldEvents(
      buildEvents('t-sum', [
        ['message.user', { messageId: 'u1', text: 'analyze' }],
        ['task.status', { status: 'running' }],
        ['tool.call', { callId: 'c1', name: 'file_read', args: { path: 'a.txt' } }],
        ['tool.result', { callId: 'c1', ok: true, result: { text: 'ok' } }],
        ['task.token', { messageId: 'a1', text: 'Here is the complete analysis of a.txt.' }],
        ['tool.call', { callId: 'f1', name: 'task_finish', args: { summary: 'Done analyzing.' } }],
      ]),
    )
    const live = toThreadMessages(withTextBeforeFinish, true)[1]!.content as readonly {
      type: string
      data?: { parts?: { kind: string }[] }
    }[]
    const done = toThreadMessages(withTextBeforeFinish, false)[1]!.content as readonly {
      type: string
      data?: { parts?: { kind: string }[] }
    }[]
    expect(live.some((part) => part.type === 'data-summary')).toBe(false)
    expect(done.some((part) => part.type === 'data-summary')).toBe(false)
    expect(live[0]!.data?.parts?.some((part) => part.kind === 'notice')).toBe(true)
    expect(done[0]!.data?.parts?.some((part) => part.kind === 'notice')).toBe(true)

    // Contrast: when there is no answer text at all, summary stays below process both live and finished.
    const summaryOnly = foldEvents(
      buildEvents('t-sum2', [
        ['message.user', { messageId: 'u1', text: 'run' }],
        ['task.status', { status: 'running' }],
        ['tool.call', { callId: 'c1', name: 'file_read', args: { path: 'a.txt' } }],
        ['tool.result', { callId: 'c1', ok: true, result: {} }],
        ['tool.call', { callId: 'f1', name: 'task_finish', args: { summary: 'Only summary.' } }],
      ]),
    )
    const liveSummary = toThreadMessages(summaryOnly, true)[1]!.content as readonly { type: string }[]
    const doneSummary = toThreadMessages(summaryOnly, false)[1]!.content as readonly { type: string }[]
    expect(liveSummary.map((part) => part.type)).toEqual(['data-process', 'data-summary'])
    expect(doneSummary.map((part) => part.type)).toEqual(['data-process', 'data-summary'])
  })

  it('keeps pure text plain, converges speak-then-tool into one process, and handles error turns consistently', () => {
    const pureText = foldEvents(
      buildEvents('t-plain', [
        ['message.user', { messageId: 'u1', text: 'hi' }],
        ['task.status', { status: 'running' }],
        ['task.token', { messageId: 'a1', text: 'hello there' }],
      ]),
    )
    expect((toThreadMessages(pureText, true)[1]!.content as readonly { type: string }[]).map((p) => p.type)).toEqual(['text'])
    expect((toThreadMessages(pureText, false)[1]!.content as readonly { type: string }[]).map((p) => p.type)).toEqual(['text'])

    // Speak first, then invoke a tool -> converges into a single process block.
    const speakThenTool = foldEvents(
      buildEvents('t-mix', [
        ['message.user', { messageId: 'u1', text: 'check file' }],
        ['task.status', { status: 'running' }],
        ['task.token', { messageId: 'a1', text: 'let me inspect that' }],
        ['tool.call', { callId: 'c1', name: 'file_list', args: { path: '.' } }],
        ['tool.result', { callId: 'c1', ok: true, result: {} }],
      ]),
    )
    const liveMix = toThreadMessages(speakThenTool, true)[1]!.content as readonly {
      type: string
      data?: { parts?: { kind: string }[] }
    }[]
    expect(liveMix.map((p) => p.type)).toEqual(['data-process'])
    expect(liveMix[0]!.data?.parts?.map((p) => p.kind)).toEqual(['text', 'tool'])

    // Error without tools: never wrapped in a process shell.
    const errorNoTools = foldEvents(
      buildEvents('t-err1', [
        ['message.user', { messageId: 'u1', text: 'go' }],
        ['task.failed', { message: 'boom', category: 'internal' }],
      ]),
    )
    expect((toThreadMessages(errorNoTools, true)[1]!.content as readonly { type: string }[]).map((p) => p.type)).toEqual(['data-error'])
    expect((toThreadMessages(errorNoTools, false)[1]!.content as readonly { type: string }[]).map((p) => p.type)).toEqual(['data-error'])

    // Error after a failed tool: process stays above error and marks warn on completion.
    const errorWithTool = foldEvents(
      buildEvents('t-err2', [
        ['message.user', { messageId: 'u1', text: 'go' }],
        ['tool.call', { callId: 'c1', name: 'shell_run', args: { command: 'false' } }],
        ['tool.result', { callId: 'c1', ok: false, error: 'exit 1' }],
        ['task.failed', { message: 'command failed', category: 'tool' }],
      ]),
    )
    const liveErr = toThreadMessages(errorWithTool, true)[1]!.content as readonly { type: string }[]
    const doneErr = toThreadMessages(errorWithTool, false)[1]!.content as readonly {
      type: string
      data?: { failed?: number; warn?: boolean }
    }[]
    expect(liveErr.map((p) => p.type)).toEqual(['data-process', 'data-error'])
    expect(doneErr.map((p) => p.type)).toEqual(['data-process', 'data-error'])
    expect(doneErr[0]!.data).toMatchObject({ failed: 1, warn: true })
  })
})

describe('thread process state isolation and link humanization', () => {
  const sharedClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  function renderSideThread(taskId: string, view: TaskView, running: boolean, messages?: ThreadMessageLike[]) {
    return (
      <QueryClientProvider client={sharedClient}>
        <TooltipProvider>
          <TaskContext.Provider value={makeTaskContext(view, running, taskId)}>
            <Thread
              messages={messages ?? toThreadMessages(view, running)}
              working={running}
              placeholder="input"
              onSend={vi.fn(async () => undefined)}
              draftKey={taskId}
            />
          </TaskContext.Provider>
        </TooltipProvider>
      </QueryClientProvider>
    )
  }

  it('isolates fold state across direct task switches with identical turn ids and keeps what the reader opened across prepend', () => {
    const makeLiveTask = (taskId: string) =>
      foldEvents(
        buildEvents(taskId, [
          ['message.user', { messageId: 'u1', text: `prompt-${taskId}` }],
          ['task.status', { status: 'running' }],
          ['tool.call', { callId: 'c1', name: 'file_list', args: { path: '.' } }],
          ['tool.result', { callId: 'c1', ok: true, result: {} }],
        ]),
      )

    const viewA = makeLiveTask('t-a')
    const viewB = makeLiveTask('t-b')
    // Both have the same assistant message id `a-turn-1`.
    expect(toThreadMessages(viewA, true)[1]!.id).toBe(toThreadMessages(viewB, true)[1]!.id)

    const rendered = render(renderSideThread('t-a', viewA, true))
    const headerA = rendered.container.querySelector<HTMLButtonElement>('[data-process-block] button')!
    // A running process is one line until the reader opens it.
    expect(headerA.getAttribute('aria-expanded')).toBe('false')

    // User opens task A's live process.
    fireEvent.click(headerA)
    expect(headerA.getAttribute('aria-expanded')).toBe('true')

    // Prepend older messages in the SAME task A: manual fold state must survive index shift.
    const olderMessage: ThreadMessageLike = {
      id: 'u-older',
      role: 'user',
      content: [{ type: 'text', text: 'older message' }],
      createdAt: new Date(Date.UTC(2026, 11, 7, 8, 0, 0)),
      metadata: { custom: { attachments: [], picks: [], reactions: [] } },
    }
    rendered.rerender(renderSideThread('t-a', viewA, true, [olderMessage, ...toThreadMessages(viewA, true)]))
    expect(rendered.container.querySelector<HTMLButtonElement>('[data-process-block] button')!.getAttribute('aria-expanded')).toBe('true')

    // Switch directly to task B without an empty frame: task B's process does not inherit A's open state.
    rendered.rerender(renderSideThread('t-b', viewB, true))
    expect(rendered.container.querySelector<HTMLButtonElement>('[data-process-block] button')!.getAttribute('aria-expanded')).toBe('false')
  })

  it('humanizes signed preview URLs inside live process intermediate text', () => {
    const signedUrl = 'http://192.0.2.10:3020/p/t1/index.html?exp=1765000000&sig=abc_DEF-123'
    const view = foldEvents(
      buildEvents('t-preview', [
        ['message.user', { messageId: 'u1', text: 'build site' }],
        ['task.status', { status: 'running' }],
        ['tool.call', { callId: 'c1', name: 'preview.publish', args: { file: 'index.html' } }],
        ['tool.result', { callId: 'c1', ok: true, result: {} }],
        ['task.token', { messageId: 'a1', text: `Preview ready: ${signedUrl}` }],
      ]),
    )
    const rendered = render(renderSideThread('t-preview', view, true))
    const block = rendered.container.querySelector('[data-process-block]')!
    expect(block.textContent).not.toContain('sig=abc_DEF-123')
    expect(block.textContent).not.toContain('http://192.0.2.10:3020/p/t1/index.html')
  })
})
