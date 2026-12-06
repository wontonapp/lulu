// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SettingsPage, SettingsProfilePage, SettingsWechatPage } from '../src/features/settings/settings-page'
import { SettingsConnectorsPage } from '../src/features/settings/settings-page'
import { GroupSettingsPage } from '../src/features/groups/group-settings-page'
import { ScheduleNewPage } from '../src/features/scheduled/schedule-pages'
import { ThemeProvider } from '../src/lib/theme'

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
    if (url.includes('/api/connectors/market')) return Promise.resolve(json({ items: [], nextCursor: null, syncing: false }))
    if (url.endsWith('/api/connectors')) return Promise.resolve(json({ connectors: [], catalog: [] }))
    if (url.endsWith('/api/wechat')) return Promise.resolve(json({ link: null, login: null }))
    if (url.endsWith('/api/groups/g1/limits')) return Promise.resolve(json({ defaultPoints: 200, points: null, tiers: [5, 10, 25, 50] }))
    if (url.endsWith('/api/groups/g1')) return Promise.resolve(json({ group: { id: 'g1', name: '苏州周末', members: [], muted: false, joined: true, owner: false, typing: [], tiers: [5, 10, 25, 50], avgPoints: 5 } }))
    if (url.endsWith('/api/schedules')) return Promise.resolve(json({ schedules: [] }))
    if (url.includes('/api/profile')) return Promise.resolve(json({ profile: { name: '', cardIntro: '', humanButton: 'all', occupation: '', reply: '', timezone: '', memoryEnabled: true } }))
    if (url.endsWith('/api/auth/me')) return Promise.resolve(json({ user: { id: 'u1', username: 'u1', role: 'member' } }))
    if (url.endsWith('/api/agent')) return Promise.resolve(json({ agent: { name: '三花' }, tasks: [] }))
    if (url.endsWith('/api/nav')) return Promise.resolve(json({ slots: [], pages: {}, unread: 0, waiting: false, running: 0 }))
    return Promise.resolve(json({}))
  }))
  window.matchMedia = ((query: string) => ({ matches: query.includes('max-width: 767px'), media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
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

function Location() {
  return <span data-testid="where">{useLocation().pathname}</span>
}

function mount(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <MemoryRouter initialEntries={path === '/settings' ? ['/me', '/settings'] : [path]}>
          <Routes>
            <Route path="/me" element={<div>我的页</div>} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/settings/profile" element={<SettingsProfilePage />} />
            <Route path="/settings/connectors" element={<SettingsConnectorsPage />} />
            <Route path="/settings/wechat" element={<SettingsWechatPage />} />
            <Route path="/group/:groupId/settings" element={<GroupSettingsPage />} />
            <Route path="/scheduled/new" element={<ScheduleNewPage />} />
          </Routes>
          <Location />
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

describe('settings pages', () => {
  it('shows the sections as links to their own pages', async () => {
    mount('/settings')
    fireEvent.click(await screen.findByRole('button', { name: '关于我' }))
    expect(screen.getByTestId('where').textContent).toBe('/settings/profile')
    expect(await screen.findByLabelText('显示名')).toBeTruthy()
    await waitFor(() => expect(document.activeElement?.textContent?.trim()).toBe('关于我'))
    fireEvent.click(screen.getAllByLabelText('返回')[0]!)
    expect(screen.getByTestId('where').textContent).toBe('/settings')
    await waitFor(() => expect(document.activeElement?.textContent?.trim()).toBe('关于我'))
  })

  it('opens the wechat page from the list', async () => {
    mount('/settings')
    fireEvent.click(await screen.findByRole('button', { name: '微信' }))
    expect(screen.getByTestId('where').textContent).toBe('/settings/wechat')
  })

  it('renders connectors directly as a page without a dialog', async () => {
    mount('/settings/connectors')
    expect(await screen.findByText('还没有连接器。')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('has an address for group settings', async () => {
    mount('/group/g1/settings')
    expect(await screen.findByText('群设置')).toBeTruthy()
    expect(screen.getByTestId('where').textContent).toBe('/group/g1/settings')
    await waitFor(() => expect(screen.getByRole('slider').getAttribute('aria-valuenow')).toBe('4'))
  })

  it('has an address for a new schedule', async () => {
    mount('/scheduled/new')
    expect((await screen.findAllByText('新建定时任务')).length).toBeGreaterThan(0)
  })
})
