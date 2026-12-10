// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useEffect, type ComponentType } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { preload, Retryable } from '../src/lib/retryable'
import { AppShell, ContentLoading } from '../src/features/shell/app-shell'

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(json({}))))
  window.matchMedia = ((query: string) => ({
    matches: query.includes('max-width: 767px'),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const later = <T,>() => {
  let done!: (value: T) => void
  const promise = new Promise<T>((resolve) => (done = resolve))
  return { promise, done }
}

function mount(pages: Record<string, () => Promise<{ default: ComponentType }>>, entry: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route element={<AppShell warm={[]} />}>
            {Object.entries(pages).map(([path, load]) => (
              <Route key={path} path={path} element={<Retryable load={load} fallback={<ContentLoading />} />} />
            ))}
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('switching between the phone tab pages', () => {
  it('keeps the same tab bar on screen while the page under it changes', async () => {
    const mounts = vi.fn()
    const Me = () => <p>我的页</p>
    const Messages = () => <p>消息页</p>
    mount({ '/me': async () => ({ default: Me }), '/messages': async () => ({ default: Messages }) }, '/me')
    await screen.findByText('我的页')
    const bar = screen.getByRole('navigation')
    new MutationObserver(mounts).observe(bar.parentElement!, { childList: true })

    fireEvent.click(screen.getByRole('link', { name: /消息/ }))
    await screen.findByText('消息页')
    expect(screen.getByRole('navigation')).toBe(bar)
    expect(mounts).not.toHaveBeenCalled()
  })

  it('keeps the bar while the next page is still on its way', async () => {
    const slow = later<{ default: ComponentType }>()
    mount({ '/me': async () => ({ default: () => <p>我的页</p> }), '/messages': () => slow.promise }, '/me')
    await screen.findByText('我的页')
    const bar = screen.getByRole('navigation')

    fireEvent.click(screen.getByRole('link', { name: /消息/ }))
    expect(screen.getByRole('navigation')).toBe(bar)

    await act(async () => slow.done({ default: () => <p>消息页</p> }))
    await screen.findByText('消息页')
  })

  it('opens a page whose code already arrived without a wait in between', async () => {
    const seen: string[] = []
    const Messages = () => <p>消息页</p>
    const messages = async () => ({ default: Messages })
    const Watch = () => {
      useEffect(() => {
        seen.push('wait')
      }, [])
      return null
    }
    const client = new QueryClient()
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/me']}>
          <Routes>
            <Route element={<AppShell warm={[messages]} />}>
              <Route path="/me" element={<p>我的页</p>} />
              <Route path="/messages" element={<Retryable load={messages} fallback={<Watch />} />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    preload(messages)
    await act(async () => undefined)

    fireEvent.click(screen.getByRole('link', { name: /消息/ }))
    screen.getByText('消息页')
    expect(seen).toEqual([])
  })

  it('opens the next page after one failed to download', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const Chat = () => <p>对话页</p>
    mount({ '/': async () => ({ default: Chat }), '/messages': () => Promise.reject(new Error('Failed to fetch')) }, '/')
    await screen.findByText('对话页')

    fireEvent.click(screen.getByRole('link', { name: /消息/ }))
    await screen.findByRole('button', { name: /重试|等网络/ })
    expect(screen.queryByText('对话页')).toBeNull()

    fireEvent.click(screen.getAllByRole('link')[1]!)
    await screen.findByText('对话页')
    expect(screen.queryByRole('button', { name: /重试|等网络/ })).toBeNull()
  })

  it('keeps the bar on an address with a trailing slash', async () => {
    mount({ '/me': async () => ({ default: () => <p>我的页</p> }) }, '/me/')
    await screen.findByText('我的页')
    expect(screen.getByRole('navigation')).toBeTruthy()
  })

  it('leaves a page without tabs the whole screen', async () => {
    mount({ '/tasks': async () => ({ default: () => <p>任务页</p> }) }, '/tasks')
    await screen.findByText('任务页')
    expect(screen.queryByRole('navigation')).toBeNull()
  })
})

describe('fetching the tab pages ahead of the tap', () => {
  const idle = (pages: (() => Promise<{ default: ComponentType }>)[]) => {
    vi.useFakeTimers()
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/me']}>
          <Routes>
            <Route element={<AppShell warm={pages} />}>
              <Route path="/me" element={<p>我的页</p>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    act(() => void vi.advanceTimersByTime(10_000))
    vi.useRealTimers()
  }
  afterEach(() => {
    vi.useRealTimers()
    Reflect.deleteProperty(navigator, 'connection')
  })

  it('fetches them once the page has gone quiet', () => {
    const messages = vi.fn(async () => ({ default: () => <p>消息页</p> }))
    idle([messages])
    expect(messages).toHaveBeenCalledTimes(1)
  })

  it('fetches nothing for a reader who asked to save data', () => {
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } })
    const messages = vi.fn(async () => ({ default: () => <p>消息页</p> }))
    idle([messages])
    expect(messages).not.toHaveBeenCalled()
  })

  it('fetches nothing on a slow radio', () => {
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { effectiveType: '3g' } })
    const messages = vi.fn(async () => ({ default: () => <p>消息页</p> }))
    idle([messages])
    expect(messages).not.toHaveBeenCalled()
  })

  it('fetches nothing while the network is down', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const messages = vi.fn(async () => ({ default: () => <p>消息页</p> }))
    idle([messages])
    expect(messages).not.toHaveBeenCalled()
    vi.restoreAllMocks()
  })
})
