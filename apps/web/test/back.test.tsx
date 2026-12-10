// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BrowserRouter, Link, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { ConnectPage } from '../src/features/connect/connect-page'
import { FilesPage } from '../src/features/files/files-page'
import { HelpPage } from '../src/features/help/help-page'
import { NotificationsPage } from '../src/features/notifications/notifications-page'
import { LuluPage } from '../src/features/lulu/lulu-page'
import { LuluPersonaPage } from '../src/features/lulu/persona-page'
import { LuluProactivePage } from '../src/features/lulu/proactive-page'
import { LuluProfilePage } from '../src/features/lulu/lulu-sections'
import { SettingsDisplayPage, SettingsNotificationsPage, SettingsPage } from '../src/features/settings/settings-page'
import { parentOf } from '../src/lib/back'
import { ThemeProvider } from '../src/lib/theme'
import { ROUTES } from '../src/routes'

import { backButtons, findBack, findLinkTo, linkTo } from './find'

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
let phone = true

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
    if (url.includes('/help/')) return Promise.resolve(new Response('# 帮助\n', { status: 200 }))
    if (url.endsWith('/api/connect/')) return Promise.resolve(json({ wechat: null, webhooks: {}, platforms: [] }))
    if (url.includes('/api/files')) return Promise.resolve(json({ items: [], next: null }))
    if (url.endsWith('/api/auth/me')) return Promise.resolve(json({ user: { id: 'u1', username: 'u1', role: 'member' } }))
    if (url.endsWith('/api/agent')) return Promise.resolve(json({ agent: { name: '三花' }, tasks: [] }))
    return Promise.resolve(json({}))
  }))
  window.matchMedia = ((query: string) => ({ matches: phone && query.includes('max-width: 767px'), media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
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

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>
}

const where = (): string => screen.getByTestId('where').textContent ?? ''

/** A fresh tab on `path`: nothing of ours behind it. */
function open(path: string) {
  window.history.replaceState(null, '', path)
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ThemeProvider>
        <TooltipProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/" element={<Link to="/files">去文件</Link>} />
            <Route path="/me" element={<><Link to="/settings">去设置</Link><Link to="/lulu">去噜噜</Link></>} />
            <Route path="/messages" element={<Link to="/help">去帮助</Link>} />
            <Route path="/files" element={<FilesPage />} />
            <Route path="/help" element={<HelpPage />} />
            <Route path="/notifications" element={<NotificationsPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/settings/profile" element={<LuluProfilePage />} />
            <Route path="/lulu" element={<LuluPage />} />
            <Route path="/lulu/persona" element={<LuluPersonaPage />} />
            <Route path="/lulu/proactive" element={<LuluProactivePage />} />
            <Route path="/settings/display" element={<SettingsDisplayPage />} />
            <Route path="/settings/notifications" element={<SettingsNotificationsPage />} />
            <Route path="/settings/connect" element={<ConnectPage />} />
          </Routes>
          <Where />
        </BrowserRouter>
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

const CARD_PAGES = ['/files', '/help', '/settings', '/lulu']

describe('the back control at the top left of a page', () => {
  it.each(CARD_PAGES.flatMap((path) => [[path, '手机'], [path, '电脑']]))('steps up to 我的 from %s opened by its address (%s)', async (path, device) => {
    phone = device === '手机'
    open(path)
    fireEvent.click(await findBack())
    await waitFor(() => expect(where()).toBe('/me'))
  })

  it.each([['手机'], ['电脑']])('steps up to 消息 from the notices opened by their address (%s)', async (device) => {
    phone = device === '手机'
    open('/notifications')
    fireEvent.click(await findBack())
    await waitFor(() => expect(where()).toBe('/messages'))
  })

  it.each([['手机', '/messages', '去帮助', '/help'], ['电脑', '/messages', '去帮助', '/help'], ['手机', '/', '去文件', '/files'], ['电脑', '/', '去文件', '/files']])('returns to the page it was opened from, like the browser back (%s, from %s)', async (device, from, link, to) => {
    phone = device === '手机'
    open(from)
    fireEvent.click(screen.getByRole('link', { name: link }))
    await waitFor(() => expect(where()).toBe(to))
    fireEvent.click(await findBack())
    await waitFor(() => expect(where()).toBe(from))
  })

  it.each([['/lulu/proactive'], ['/settings/profile'], ['/settings/connect']])('steps up from the lulu section %s opened by its address to the lulu page, on a phone and beside the list', async (path) => {
    for (const device of ['手机', '电脑']) {
      phone = device === '手机'
      open(path)
      fireEvent.click(await findBack())
      await waitFor(() => expect(where()).toBe('/lulu'))
      cleanup()
    }
  })

  it('leaves the lulu page in one step after several sections were opened beside the list (电脑)', async () => {
    phone = false
    open('/me')
    fireEvent.click(screen.getByRole('link', { name: '去噜噜' }))
    fireEvent.click(await findLinkTo('/lulu/proactive'))
    await waitFor(() => expect(where()).toBe('/lulu/proactive'))
    fireEvent.click(linkTo('/lulu/persona')!)
    await waitFor(() => expect(where()).toBe('/lulu/persona'))
    fireEvent.click(backButtons()[0]!)
    await waitFor(() => expect(where()).toBe('/me'))
  })

  it('steps up from the section the lulu page already shows beside the list to 我的, where nothing would change (电脑)', async () => {
    phone = false
    open('/lulu/persona')
    fireEvent.click(await findBack())
    await waitFor(() => expect(where()).toBe('/me'))
  })

  it('leaves the settings in one step after several sections were opened beside the list (电脑)', async () => {
    phone = false
    open('/me')
    fireEvent.click(screen.getByRole('link', { name: '去设置' }))
    fireEvent.click(await findLinkTo('/settings/display'))
    await waitFor(() => expect(where()).toBe('/settings/display'))
    fireEvent.click(linkTo('/settings/notifications')!)
    await waitFor(() => expect(where()).toBe('/settings/notifications'))
    fireEvent.click(backButtons()[0]!)
    await waitFor(() => expect(where()).toBe('/me'))
  })

  it.each([['电脑', '/me'], ['手机', '/settings']])('steps up from a settings section opened by its address to the page that looks different (%s)', async (device, up) => {
    phone = device === '手机'
    open('/settings/notifications')
    fireEvent.click(await findBack())
    await waitFor(() => expect(where()).toBe(up))
  })

  it('leaves no way back into the page it stepped up from', async () => {
    phone = true
    open('/files')
    const before = window.history.length
    fireEvent.click(await findBack())
    await waitFor(() => expect(where()).toBe('/me'))
    expect(window.history.length).toBe(before)
  })
})

describe('the page above each page', () => {
  it('is 我的 for everything opened from its cards, never the main talk', () => {
    for (const path of [...CARD_PAGES, '/pages', '/projects', '/app/x', '/admin', '/bounties', '/admin/bounties']) expect(parentOf(path)).toBe('/me')
  })

  it('is the lulu page for each of its sections, and for the pages it opens', () => {
    const sections = ['/lulu/persona', '/lulu/proactive', '/settings/profile', '/memory', '/settings/models', '/settings/quota', '/settings/display-rules', '/pets', '/pets/starter', '/settings/connect', '/settings/connect/wechat', '/settings/connect/feishu', '/settings/connect/wecom', '/settings/connect/more', '/scheduled']
    for (const path of sections) expect(parentOf(path)).toBe('/lulu')
  })

  it('keeps the deeper pages under the page they were opened from', () => {
    expect(parentOf('/scheduled/new')).toBe('/scheduled')
    expect(parentOf('/scheduled/s1')).toBe('/scheduled')
    expect(parentOf('/pets/p1')).toBe('/pets')
    expect(parentOf('/pets/shop')).toBe('/pets')
    expect(parentOf('/settings/connect/installed/x')).toBe('/settings/connect')
    expect(parentOf('/settings/connect/catalog/email')).toBe('/settings/connect')
  })

  it('has no page of its own for the old lulu settings', () => {
    expect(ROUTES.some((route) => route.path === '/settings/lulu')).toBe(false)
  })

  it('is 消息 for the notices, which are opened from there', () => {
    expect(parentOf('/notifications')).toBe('/messages')
  })

  it('sends task and side windows to their lists, a pet to the pets', () => {
    expect(parentOf('/t/t1')).toBe('/tasks')
    expect(parentOf('/side/t1')).toBe('/tasks')
    expect(parentOf('/pets/p1')).toBe('/pets')
  })

  it('keeps the ids of the page it came from', () => {
    expect(parentOf('/pages/p1/compare')).toBe('/pages/p1')
    expect(parentOf('/group/g1/settings')).toBe('/group/g1')
    expect(parentOf('/settings/connect/catalog/email/install')).toBe('/settings/connect/catalog/email')
  })

  it('exists for every signed-in page except the tab roots, the redirects and the standalone views', () => {
    const rootless = ROUTES.filter((route) => route.auth && !route.parent).map((route) => route.path)
    expect(rootless.sort()).toEqual(['/', '/me', '/messages', '/platform-icons', '/settings/connectors', '/settings/connectors/:id', '/settings/connectors/install', '/settings/wechat', '/welcome'].sort())
  })

  it('names a real page', () => {
    for (const route of ROUTES) if (route.parent) expect(ROUTES.some((one) => one.path === route.parent)).toBe(true)
  })
})
