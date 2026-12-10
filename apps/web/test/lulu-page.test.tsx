// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ConnectPage, ConnectWechatPage } from '../src/features/connect/connect-page'
import { ChannelPage } from '../src/features/connect/channel-page'
import { ConnectMorePage } from '../src/features/connect/more-page'
import { LuluPage } from '../src/features/lulu/lulu-page'
import { LuluProfilePage } from '../src/features/lulu/lulu-sections'
import { LuluPersonaPage } from '../src/features/lulu/persona-page'
import { LuluProactivePage } from '../src/features/lulu/proactive-page'
import { ScheduledPage } from '../src/features/scheduled/scheduled-page'
import { SettingsNotificationsPage, SettingsPage } from '../src/features/settings/settings-page'
import { ThemeProvider } from '../src/lib/theme'
import { setCacheOwner } from '../src/lib/query-cache'

import { backButtons, findBack, findLinkTo, linkTo } from './find'

const toasts = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), toasts) }))

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const calls = (url: string, method: string): Record<string, unknown>[] =>
  vi.mocked(fetch).mock.calls.filter(([input, init]) => String(input).endsWith(url) && (init?.method ?? 'GET') === method).map(([, init]) => JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)

let phone = true
let heartbeat = { enabled: false, quietHours: '22:00-08:00', list: '看看邮件', intervalMinutes: 30 }
let heartbeatFails = false
let agent = { name: '三花', persona: '爽快', state: 'idle' }

beforeEach(() => {
  sessionStorage.clear()
  toasts.error.mockClear()
  toasts.success.mockClear()
  setCacheOwner('u1', true)
  phone = true
  heartbeatFails = false
  heartbeat = { enabled: false, quietHours: '22:00-08:00', list: '看看邮件', intervalMinutes: 30 }
  agent = { name: '三花', persona: '爽快', state: 'idle' }
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
    const method = init?.method ?? 'GET'
    if (url.endsWith('/api/agent/heartbeat')) {
      if (method === 'PATCH') {
        if (heartbeatFails) return Promise.resolve(json({ error: { code: 'internal', message: 'boom' } }, 500))
        heartbeat = { ...heartbeat, ...(JSON.parse(String(init?.body)) as object) }
      }
      return Promise.resolve(json(heartbeat))
    }
    if (url.endsWith('/api/agent') && method === 'PATCH') {
      agent = { ...agent, ...(JSON.parse(String(init?.body)) as object) }
      return Promise.resolve(json({ agent }))
    }
    if (url.endsWith('/api/agent')) return Promise.resolve(json({ agent, chats: [], tasks: [] }))
    if (url.endsWith('/api/auth/me')) return Promise.resolve(json({ user: { id: 'u1', username: 'u1', role: 'member' } }))
    if (url.endsWith('/api/connect/')) return Promise.resolve(json({ wechat: null, webhooks: {}, platforms: [] }))
    if (url.endsWith('/api/channels')) return Promise.resolve(json({ channels: [] }))
    if (url.endsWith('/api/wechat')) return Promise.resolve(json({ link: null, login: null }))
    if (url.includes('/api/connect/market')) return Promise.resolve(json({ items: [], nextCursor: null, syncing: false }))
    if (url.endsWith('/api/schedules')) return Promise.resolve(json({ schedules: [] }))
    if (url.includes('/api/profile')) return Promise.resolve(json({ profile: { name: '', cardIntro: '', humanButton: 'all', occupation: '', reply: '', timezone: '', memoryEnabled: true } }))
    return Promise.resolve(json({}))
  }))
  window.matchMedia = ((query: string) => ({ matches: phone && query.includes('max-width: 767px'), media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver
  Element.prototype.scrollTo = (() => undefined) as Element['scrollTo']
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const Where = () => <span data-testid="where">{useLocation().pathname}</span>
const where = (): string => screen.getByTestId('where').textContent ?? ''

function mount(entries: string[]) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ThemeProvider>
        <MemoryRouter initialEntries={entries}>
          <Routes>
            <Route path="/me" element={<><Link to="/lulu">去噜噜</Link><Link to="/settings">去设置</Link></>} />
            <Route path="/lulu" element={<LuluPage />} />
            <Route path="/lulu/persona" element={<LuluPersonaPage />} />
            <Route path="/lulu/proactive" element={<LuluProactivePage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/settings/notifications" element={<SettingsNotificationsPage />} />
            <Route path="/settings/profile" element={<LuluProfilePage />} />
            <Route path="/settings/connect" element={<ConnectPage />} />
            <Route path="/settings/connect/wechat" element={<ConnectWechatPage />} />
            <Route path="/settings/connect/feishu" element={<ChannelPage channel="feishu" />} />
            <Route path="/settings/connect/wecom" element={<ChannelPage channel="wecom" />} />
            <Route path="/settings/connect/more" element={<ConnectMorePage />} />
            <Route path="/scheduled" element={<ScheduledPage />} />
            <Route path="/memory" element={<span>记忆</span>} />
            <Route path="/pets" element={<span>我的噜噜</span>} />
            <Route path="/pets/starter" element={<span>换形象</span>} />
            <Route path="/settings/models" element={<span>模型</span>} />
            <Route path="/settings/quota" element={<span>用量</span>} />
            <Route path="/settings/display-rules" element={<span>变身规则</span>} />
          </Routes>
          <Where />
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

const ROWS = [
  '/lulu/persona', '/pets/starter', '/pets', '/settings/display-rules',
  '/settings/profile', '/memory',
  '/settings/connect/wechat', '/settings/connect/feishu', '/settings/connect/wecom', '/settings/connect', '/settings/connect/more',
  '/lulu/proactive', '/scheduled',
  '/settings/models', '/settings/quota',
]

describe('the lulu page', () => {
  it.each(ROWS.map((href) => [href]))('has a row that opens %s', async (href) => {
    mount(['/lulu'])
    expect(await findLinkTo(href)).toBeTruthy()
  })

  it.each([['/lulu/persona'], ['/lulu/proactive'], ['/settings/profile'], ['/settings/connect'], ['/settings/connect/wechat'], ['/settings/connect/feishu'], ['/settings/connect/more'], ['/scheduled']])('opens %s from its row and comes back to the lulu page', async (href) => {
    mount(['/me', '/lulu'])
    fireEvent.click(await findLinkTo(href), { detail: 1 })
    await waitFor(() => expect(where()).toBe(href))
    fireEvent.click(await findBack())
    await waitFor(() => expect(where()).toBe('/lulu'))
  })

  it.each([['/lulu/proactive'], ['/settings/profile'], ['/settings/connect/more'], ['/scheduled']])('steps up to the lulu page from %s opened by its address', async (href) => {
    mount([href])
    fireEvent.click(await findBack())
    await waitFor(() => expect(where()).toBe('/lulu'))
  })

  it('shows the lulu name at the top', async () => {
    mount(['/lulu'])
    expect((await screen.findAllByText('三花')).length).toBeGreaterThan(0)
  })
})

describe('the proactive switch on the lulu page', () => {
  it('saves the new value when switched', async () => {
    mount(['/lulu'])
    const toggle = await screen.findByRole('switch')
    await waitFor(() => expect(toggle.hasAttribute('disabled')).toBe(false))
    fireEvent.click(toggle)
    await waitFor(() => expect(calls('/api/agent/heartbeat', 'PATCH')).toEqual([{ enabled: true }]))
    await waitFor(() => expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true'))
  })

  it('goes back and says so when the save fails', async () => {
    heartbeatFails = true
    mount(['/lulu'])
    const toggle = await screen.findByRole('switch')
    await waitFor(() => expect(toggle.hasAttribute('disabled')).toBe(false))
    fireEvent.click(toggle)
    await waitFor(() => expect(toasts.error).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false'))
  })
})

describe('the name and personality page', () => {
  it('saves what was changed', async () => {
    mount(['/lulu/persona'])
    const name = await waitFor(() => {
      const input = document.querySelector<HTMLInputElement>('input[maxlength="40"]')
      if (!input || input.value !== '三花') throw new Error('not loaded')
      return input
    })
    fireEvent.change(name, { target: { value: '小白' } })
    fireEvent.change(document.querySelector('textarea')!, { target: { value: '慢热' } })
    fireEvent.click(document.querySelector<HTMLButtonElement>('button[type="submit"]')!)
    await waitFor(() => expect(calls('/api/agent', 'PATCH')).toEqual([{ name: '小白', persona: '慢热' }]))
    await waitFor(() => expect(toasts.success).toHaveBeenCalled())
  })

  it('does not save an empty name', async () => {
    mount(['/lulu/persona'])
    const name = await waitFor(() => {
      const input = document.querySelector<HTMLInputElement>('input[maxlength="40"]')
      if (!input || input.value !== '三花') throw new Error('not loaded')
      return input
    })
    fireEvent.change(name, { target: { value: '  ' } })
    fireEvent.click(document.querySelector<HTMLButtonElement>('button[type="submit"]')!)
    await new Promise((done) => setTimeout(done, 50))
    expect(calls('/api/agent', 'PATCH')).toEqual([])
  })
})

describe('the quiet hours and what to look at page', () => {
  it('saves them without touching the switch', async () => {
    heartbeat = { ...heartbeat, enabled: true }
    mount(['/lulu/proactive'])
    const times = await waitFor(() => {
      const found = document.querySelectorAll<HTMLInputElement>('input[type="time"]')
      if (found.length !== 2 || found[0]!.value !== '22:00') throw new Error('not loaded')
      return found
    })
    fireEvent.change(times[0]!, { target: { value: '23:00' } })
    fireEvent.change(times[1]!, { target: { value: '07:30' } })
    fireEvent.change(document.querySelector('textarea')!, { target: { value: '看日程' } })
    fireEvent.click(document.querySelector<HTMLButtonElement>('button[type="submit"]')!)
    await waitFor(() => expect(calls('/api/agent/heartbeat', 'PATCH')).toEqual([{ quietHours: '23:00-07:30', list: '看日程' }]))
  })

  it('says so when the save fails', async () => {
    mount(['/lulu/proactive'])
    await waitFor(() => expect(document.querySelectorAll<HTMLInputElement>('input[type="time"]')[0]?.value).toBe('22:00'))
    heartbeatFails = true
    fireEvent.click(document.querySelector<HTMLButtonElement>('button[type="submit"]')!)
    await waitFor(() => expect(toasts.error).toHaveBeenCalled())
  })
})

describe('the way back into a list', () => {
  it.each([['/lulu', '/lulu/persona'], ['/settings', '/settings/notifications']])('puts a keyboard reader back on the row they left from on %s, once, and a tap never does', async (list, row) => {
    mount(['/me', list])
    // A link opened with Enter fires a click with no pointer behind it.
    fireEvent.click(await findLinkTo(row), { detail: 0 })
    await waitFor(() => expect(where()).toBe(row))
    fireEvent.click(backButtons()[0]!)
    await waitFor(() => expect(document.activeElement).toBe(linkTo(row)))

    // Leave and come back on a fresh visit: the earlier return has been used up.
    ;(document.activeElement as HTMLElement).blur()
    fireEvent.click(backButtons()[0]!)
    await waitFor(() => expect(where()).toBe('/me'))
    fireEvent.click(screen.getByRole('link', { name: list === '/lulu' ? '去噜噜' : '去设置' }))
    await findLinkTo(row)
    expect(document.activeElement).not.toBe(linkTo(row))

    // A tap does not leave a ring on the row either.
    fireEvent.click(linkTo(row)!, { detail: 1 })
    await waitFor(() => expect(where()).toBe(row))
    fireEvent.click(backButtons()[0]!)
    await findLinkTo(row)
    expect(document.activeElement).not.toBe(linkTo(row))
  })
})
