// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { Conversation } from '../src/features/agents/conversation'
import type { Round } from '../src/features/agents/model'
import type { SuggestionProvider } from '../src/features/suggest/types'

function provider(): SuggestionProvider {
  return {
    id: 'history',
    priority: 20,
    debounceMs: 0,
    canHandle: (ctx) => ctx.text.length > 0,
    suggest: () => [{ id: 'h', source: 'history', mode: 'suffix', insertText: '一下桌面', chipLabel: '整理一下桌面', confidence: 1 }],
  }
}

const round: Round = {
  id: 'round-1',
  user: { id: 'u1', text: '帮我整理', attachments: [], reactions: [] },
  process: null,
  status: 'done',
  bubbles: [{ kind: 'text', text: '好，我看看' }],
  tasks: [],
}

function mount(props: { providers?: SuggestionProvider[]; footer?: boolean; draft?: { text: string; seq: number } | null; submitted?: (text: string) => void } = {}) {
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <TooltipProvider>
      <MemoryRouter>
        <Conversation
          name="小白"
          portrait={null}
          state="idle"
          clip={null}
          rounds={[round]}
          liveRoundId={null}
          running={false}
          ask={null}
          sideChats={[]}
          onOpenPage={() => undefined}
          onAnswer={async () => undefined}
          onStop={() => undefined}
          onSend={async () => undefined}
          onMessageSubmitted={props.submitted}
          draft={props.draft ?? null}
          suggestContext={{ chatId: 't1', chatKind: 'main', projectId: null }}
          suggestionProviders={props.providers ?? []}
          {...(props.footer ? { renderRoundFooter: (item: Round) => <button type="button" onClick={() => undefined}>{`后续 ${item.id}`}</button> } : {})}
        />
      </MemoryRouter>
    </TooltipProvider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  sessionStorage.clear()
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

describe('the main conversation and suggestions', () => {
  it('shows a ghost from a provider and accepts it with Tab', async () => {
    render(mount({ providers: [provider()] }))
    const box = screen.getByPlaceholderText('说点什么') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: '整理' } })
    await act(async () => undefined)
    const ghost = [...document.querySelectorAll('div[aria-hidden]')].find((node) => node.textContent?.includes('一下桌面'))
    expect(ghost?.textContent).toBe('整理一下桌面')
    fireEvent.keyDown(box, { key: 'Tab' })
    await waitFor(() => expect(box.value).toBe('整理一下桌面'))
  })

  it('renders the round footer after the newest round', () => {
    render(mount({ footer: true }))
    expect(screen.getByRole('button', { name: '后续 round-1' })).toBeTruthy()
  })

  it('fills and focuses the box from a chip draft', async () => {
    const view = render(mount())
    const box = screen.getByPlaceholderText('说点什么') as HTMLTextAreaElement
    view.rerender(mount({ draft: { text: '把这三条存成文件', seq: 3 } }))
    await waitFor(() => expect(box.value).toBe('把这三条存成文件'))
    await waitFor(() => expect(document.activeElement).toBe(box))
  })

  it('reports a submitted line', async () => {
    const submitted = vi.fn()
    render(mount({ submitted }))
    const box = screen.getByPlaceholderText('说点什么') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: '整理一下' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(submitted).toHaveBeenCalledWith('整理一下'))
  })
})
