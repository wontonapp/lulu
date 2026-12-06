// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { Conversation } from '../src/features/agents/conversation'
import { ThemeProvider } from '../src/lib/theme'

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

beforeEach(() => {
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

function mount(options: { running?: boolean; onStop?: () => void; onNewSideChat?: () => Promise<void>; quotaText?: string | null } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <MemoryRouter>
          <TooltipProvider>
            <Conversation
              name="三花"
              portrait="/p.png"
              state={options.running ? 'working' : 'idle'}
              running={options.running ?? false}
              liveStep="正在改页面"
              clip={null}
              rounds={[]}
              liveRoundId={null}
              ask={null}
              sideChats={[]}
              {...(options.quotaText ? { quotaText: options.quotaText } : {})}
              onNewSideChat={options.onNewSideChat ?? (async () => undefined)}
              onOpenPage={() => undefined}
              onAnswer={async () => undefined}
              onStop={options.onStop ?? (() => undefined)}
              onSend={async () => undefined}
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

  it('opens the avatar menu and can start a side chat', async () => {
    const onNew = vi.fn(async () => undefined)
    mount({ onNewSideChat: onNew })
    const avatar = await screen.findByRole('button', { name: '三花' })
    fireEvent.pointerDown(avatar, { button: 0, pointerType: 'mouse' })
    fireEvent.click(avatar)
    expect(await screen.findByRole('button', { name: '新开旁聊' })).toBeTruthy()
    expect(screen.queryByRole('link', { name: '记忆' })).toBeNull()
    expect(screen.queryByRole('link', { name: '设置' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '新开旁聊' }))
    await waitFor(() => expect(onNew).toHaveBeenCalled())
  })

  it('turns the send button into stop while working and empty', async () => {
    const stop = vi.fn()
    mount({ running: true, onStop: stop })
    const button = await screen.findByRole('button', { name: '停止' })
    fireEvent.click(button)
    expect(stop).toHaveBeenCalled()
    fireEvent.change(screen.getByPlaceholderText('说点什么'), { target: { value: '再改一下' } })
    expect(screen.queryByRole('button', { name: '停止' })).toBeNull()
    expect(screen.getByRole('button', { name: '发送' })).toBeTruthy()
  })

  it('shows the quota text in the status', async () => {
    mount({ quotaText: '到了用量上限，10 点恢复' })
    expect(await screen.findByText('到了用量上限，10 点恢复')).toBeTruthy()
  })
})
