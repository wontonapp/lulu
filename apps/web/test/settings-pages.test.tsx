// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SettingsNotificationsPage, SettingsPage } from '../src/features/settings/settings-page'
import { ConnectPage } from '../src/features/connect/connect-page'
import { CatalogInstallPage } from '../src/features/connect/install-page'
import { OldConnectorsPage, OldWechatPage } from '../src/features/connect/redirects'
import { GroupSettingsPage } from '../src/features/groups/group-settings-page'
import { ScheduleNewPage } from '../src/features/scheduled/schedule-pages'
import { ThemeProvider } from '../src/lib/theme'
import { setCacheOwner } from '../src/lib/query-cache'

import { backButtons, findBack, findLinkTo, linkTo } from './find'

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

let catalog: unknown[] = []
let previews: Record<string, unknown>[] = []

beforeEach(() => {
  sessionStorage.clear()
  setCacheOwner('u1', true)
  catalog = []
  previews = []
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
    if (url.endsWith('/api/connect/')) return Promise.resolve(json({ wechat: null, webhooks: {}, platforms: [] }))
    if (url.endsWith('/api/connect/catalog/email')) return Promise.resolve(json({ name: '邮箱', fields: catalog }))
    if (url.includes('/api/connectors/market')) return Promise.resolve(json({ items: [], nextCursor: null, syncing: false }))
    if (url.endsWith('/api/connectors') && init?.method === 'POST') return Promise.resolve(json({ id: 'c1', tools: 0, error: null }))
    if (url.endsWith('/api/connectors')) return Promise.resolve(json({ connectors: [], catalog }))
    if (url.endsWith('/api/connectors/preview')) {
      previews.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      return Promise.resolve(json({ previewId: 'p1', name: '邮箱', runtime: '', permission: '', domains: [], tools: [], version: null, license: '', docsUrl: '', oauth: false }))
    }
    if (url.endsWith('/api/wechat')) return Promise.resolve(json({ link: null, login: null }))
    if (url.endsWith('/api/groups/g1/limits')) return Promise.resolve(json({ defaultPoints: 200, points: null, tiers: [5, 10, 25, 50] }))
    if (url.endsWith('/api/groups/g1')) return Promise.resolve(json({ group: { id: 'g1', name: '苏州周末', members: [], muted: false, joined: true, owner: false, typing: [], tiers: [5, 10, 25, 50], avgPoints: 5 } }))
    if (url.endsWith('/api/schedules')) return Promise.resolve(json({ schedules: [] }))
    if (url.includes('/api/profile')) return Promise.resolve(json({ profile: { name: '', cardIntro: '', humanButton: 'all', occupation: '', reply: '', timezone: '', memoryEnabled: true } }))
    if (url.endsWith('/api/auth/me')) return Promise.resolve(json({ user: { id: 'u1', username: 'u1', role: 'member' } }))
    if (url.endsWith('/api/agent')) return Promise.resolve(json({ agent: { name: '三花' }, tasks: [] }))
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

function mount(path: string, direct = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <MemoryRouter initialEntries={direct ? [path] : path === '/settings' ? ['/me', '/settings'] : [path]}>
          <Routes>
            <Route path="/me" element={<div>我的页</div>} />
            <Route path="/start" element={<div>引导页</div>} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/settings/notifications" element={<SettingsNotificationsPage />} />
            <Route path="/settings/connectors" element={<OldConnectorsPage />} />
            <Route path="/settings/wechat" element={<OldWechatPage />} />
            <Route path="/settings/connect" element={<ConnectPage />} />
            <Route path="/settings/connect/catalog/:id/install" element={<CatalogInstallPage />} />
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
  it('previews a catalog entry with its default fields', async () => {
    catalog = [{ key: 'imapPort', label: 'IMAP 端口', value: '993' }, { key: 'email', label: '邮箱地址' }]
    mount('/settings/connect/catalog/email/install?next=%2Fstart', true)
    await waitFor(() => expect(document.querySelector('#field-imapPort')).toBeTruthy())
    fireEvent.click(await screen.findByRole('button', { name: '下一步' }))
    await waitFor(() => expect(previews).toHaveLength(1))
    expect(previews[0]).toEqual({ catalogId: 'email', fields: { imapPort: '993', email: '' } })
  })

  it('keeps automatic mail server fields folded and exposes them for unknown domains', async () => {
    catalog = [
      { key: 'email', label: '邮箱地址' },
      { advanced: true, key: 'imapHost', label: 'IMAP 服务器' },
      { advanced: true, key: 'smtpHost', label: 'SMTP 服务器' },
      { advanced: true, key: 'secure', label: '用 TLS', value: '1' },
    ]
    mount('/settings/connect/catalog/email/install', true)
    const address = await screen.findByLabelText('邮箱地址')
    fireEvent.change(address, { target: { value: 'a@qq.com' } })
    await waitFor(() => expect(document.querySelector('#field-imapHost')?.closest('details')?.open).toBe(false))
    fireEvent.change(address, { target: { value: 'a@example.com' } })
    await waitFor(() => expect(document.querySelector('#field-imapHost')?.closest('details')).toBeNull())
    fireEvent.change(address, { target: { value: 'a@qq.com' } })
    await waitFor(() => expect(document.querySelector('#field-imapHost')?.closest('details')?.open).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: '下一步' }))
    await waitFor(() => expect(previews).toHaveLength(1))
    expect(previews[0]).toEqual({ catalogId: 'email', fields: { email: 'a@qq.com', imapHost: 'imap.qq.com', smtpHost: 'smtp.qq.com', secure: '1' } })
  })

  it('submits Outlook on its own 587 server even though the directory says 465', async () => {
    catalog = [
      { key: 'email', label: '邮箱地址' },
      { advanced: true, key: 'imapHost', label: 'IMAP 服务器' },
      { advanced: true, key: 'smtpHost', label: 'SMTP 服务器' },
      { advanced: true, key: 'smtpPort', label: 'SMTP 端口', value: '465' },
    ]
    mount('/settings/connect/catalog/email/install', true)
    fireEvent.change(await screen.findByLabelText('邮箱地址'), { target: { value: 'a@outlook.com' } })
    fireEvent.click(screen.getByRole('button', { name: '下一步' }))
    await waitFor(() => expect(previews).toHaveLength(1))
    expect(previews[0]).toMatchObject({ fields: { smtpPort: '587', smtpHost: 'smtp.office365.com' } })
  })

  it('returns to the guide once installation finishes', async () => {
    catalog = [{ key: 'email', label: '邮箱地址' }]
    mount('/settings/connect/catalog/email/install?next=%2Fstart', true)
    fireEvent.change(await screen.findByLabelText('邮箱地址'), { target: { value: 'a@qq.com' } })
    fireEvent.click(screen.getByRole('button', { name: '下一步' }))
    fireEvent.click(await screen.findByRole('button', { name: '安装' }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/start'))
  })

  it('shows the sections as links to their own pages, and coming back from a tap puts no focus on the row', async () => {
    mount('/settings')
    fireEvent.click(await findLinkTo('/settings/notifications'), { detail: 1 })
    expect(screen.getByTestId('where').textContent).toBe('/settings/notifications')
    await waitFor(() => expect(document.activeElement?.matches('h1')).toBe(true))
    fireEvent.click(backButtons()[0]!)
    expect(screen.getByTestId('where').textContent).toBe('/settings')
    await findLinkTo('/settings/notifications')
    expect(document.activeElement).not.toBe(linkTo('/settings/notifications'))
  })

  it('puts a keyboard reader back on the row they left from', async () => {
    mount('/settings')
    // A link opened with Enter fires a click with no pointer behind it.
    fireEvent.click(await findLinkTo('/settings/notifications'), { detail: 0 })
    fireEvent.click(backButtons()[0]!)
    await waitFor(() => expect(document.activeElement).toBe(linkTo('/settings/notifications')))
  })

  it('falls back to 我的 when settings is opened directly', async () => {
    mount('/settings', true)
    fireEvent.click(await findBack())
    expect(screen.getByTestId('where').textContent).toBe('/me')
  })

  it('keeps the old settings addresses working', async () => {
    mount('/settings/connectors')
    expect(screen.getByTestId('where').textContent).toBe('/settings/connect')
  })

  it('renders the connect hub as a page without a dialog', async () => {
    mount('/settings/connect')
    expect(await screen.findByText('找更多 MCP、技能和插件')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('has an address for group settings', async () => {
    mount('/group/g1/settings')
    expect(await screen.findByText('群设置')).toBeTruthy()
    expect(screen.getByTestId('where').textContent).toBe('/group/g1/settings')
    await waitFor(() => expect(screen.getByTestId('limit-default').getAttribute('aria-pressed')).toBe('true'))
  })

  it('has an address for a new schedule', async () => {
    mount('/scheduled/new')
    expect((await screen.findAllByText('新建定时')).length).toBeGreaterThan(0)
  })
})
