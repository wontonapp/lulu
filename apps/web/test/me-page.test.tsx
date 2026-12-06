// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MobileTabs } from '../src/features/agents/shell'
import { MePage } from '../src/features/me/me-page'
import { TasksPage } from '../src/features/tasks/tasks-page'
import { SettingsDisplayPage, SettingsPage, SettingsQuotaPage } from '../src/features/settings/settings-page'
import { ThemeProvider } from '../src/lib/theme'
import type { User } from '../src/lib/types'

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
let user: User | null = null
let tasks: { id: string; status: string }[] = []
let storage = { bytes: 100, quotaBytes: 1000 }
let logouts = 0
Element.prototype.scrollTo = (() => undefined) as Element['scrollTo']

function stub(input: RequestInfo | URL): Promise<Response> {
  const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
  if (url.includes('/api/auth/me')) return Promise.resolve(json({ user }))
  if (url.endsWith('/api/agent')) return Promise.resolve(json({ agent: { name: '小白', pet: { id: 'p1', name: '小白', portrait: null, portraitSmall: null } }, tasks }))
  if (url.endsWith('/api/storage/usage')) return Promise.resolve(json(storage))
  if (url.endsWith('/api/nav')) return Promise.resolve(json({ slots: [{ kind: 'builtin', id: 'chat' }, { kind: 'builtin', id: 'messages' }, { kind: 'builtin', id: 'pages' }, { kind: 'builtin', id: 'pets' }], pages: {}, unread: 0, waiting: false, running: 0 }))
  if (url.endsWith('/api/auth/logout')) {
    logouts += 1
    return Promise.resolve(json({}))
  }
  if (url.includes('/api/tasks')) return Promise.resolve(json({ tasks: [] }))
  return Promise.resolve(json({}))
}

beforeEach(() => {
  user = { id: 'u1', username: 'ada', displayName: '阿达', role: 'member', quota: { maxConcurrentTasks: 3, maxStorageBytes: 1000 } }
  localStorage.clear()
  tasks = []
  storage = { bytes: 100, quotaBytes: 1000 }
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  logouts = 0
  vi.stubGlobal('fetch', vi.fn(stub))
  window.matchMedia = ((query: string) => ({
    matches: query.includes('max-width: 767px'),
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

function mount(entry = '/me', element = <MePage />) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <MemoryRouter initialEntries={[entry]}>
          <Routes>
            <Route path="/me" element={element} />
            <Route path="/tasks" element={<TasksPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/settings/display" element={<SettingsDisplayPage />} />
            <Route path="/settings/quota" element={<SettingsQuotaPage />} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>,
  )
  return { client, view }
}
const meTab = () => within(screen.getByRole('navigation')).getAllByRole('link').at(-1)!

describe('the phone tab bar', () => {
  it('has the stored entries and a link to the me page at the end', async () => {
    mount()
    const nav = screen.getByRole('navigation')
    await waitFor(() => expect(nav.querySelectorAll('a')).toHaveLength(3))
    const links = nav.querySelectorAll('a')
    expect(links[1]!.getAttribute('href')).toBe('/')
    expect(meTab().getAttribute('href')).toBe('/me')
    expect(links[links.length - 1]).toBe(meTab())
  })

  it('lights the me tab on the me page and on its subpages', async () => {
    mount()
    await waitFor(() => expect(screen.getByRole('navigation').querySelectorAll('a')).toHaveLength(3))
    expect(meTab().getAttribute('aria-current')).toBe('page')
    expect(screen.getByRole('navigation').querySelectorAll('a')[1]!.getAttribute('aria-current')).toBeNull()

    cleanup()
    mount('/tasks', <TasksPage />)
    expect(meTab().getAttribute('aria-current')).toBe('page')
  })

  it('counts unfinished tasks on the me tab', async () => {
    tasks = [
      { id: 't1', status: 'running' },
      { id: 't2', status: 'waiting_user' },
      { id: 't3', status: 'done' },
    ]
    mount()
    await waitFor(() => expect(meTab().querySelector('[data-testid="me-badge"]')?.textContent).toBe('2'))
  })

  it('shows the lulu picture on the chat tab and a fixed icon on mine', async () => {
    mount()
    const links = await waitFor(() => {
      const found = screen.getByRole('navigation').querySelectorAll('a')
      expect(found).toHaveLength(3)
      return found
    })
    expect(links[1]!.querySelector('[role="img"]')).toBeTruthy()
    expect(links[2]!.querySelector('svg')).toBeTruthy()
  })
})

describe('the me page', () => {
  it('opens lulu settings from the header and groups the links', async () => {
    tasks = [
      { id: 't1', status: 'running' },
      { id: 't2', status: 'waiting_user' },
      { id: 't3', status: 'done' },
    ]
    mount()
    const header = await screen.findByRole('link', { name: /阿达/ })
    expect(header.getAttribute('href')).toBe('/settings/lulu')
    expect(screen.getByText(/阿达/)).toBeTruthy()
    expect(screen.getByRole('link', { name: /^任务/ }).getAttribute('href')).toBe('/tasks')
    expect(screen.getByRole('link', { name: '活动' }).getAttribute('href')).toBe('/pets/activities')
    expect(screen.getByRole('link', { name: '我的噜噜' }).getAttribute('href')).toBe('/pets')
    expect(screen.getAllByRole('link', { name: '我的网页' }).some((link) => link.getAttribute('href') === '/pages')).toBe(true)
    expect(screen.getByRole('link', { name: '项目' }).getAttribute('href')).toBe('/projects')
    expect(screen.getByRole('link', { name: '定时任务' }).getAttribute('href')).toBe('/scheduled')
    expect(screen.queryByRole('link', { name: 'Agent 设置' })).toBeNull()
    await waitFor(() => expect(screen.getByTestId('me-task-count').textContent).toBe('2'))
  })

  it('keeps the usage meters out of the page', async () => {
    mount()
    await screen.findByRole('link', { name: /阿达/ })
    expect(screen.queryByText('同时运行')).toBeNull()
  })

  it('warns at 90% storage and opens the usage settings', async () => {
    storage = { bytes: 900, quotaBytes: 1000 }
    mount()
    fireEvent.click(await screen.findByTestId('storage-alert'))
    expect(await screen.findByText('同时运行')).toBeTruthy()
    expect(screen.getByText('存储')).toBeTruthy()
  })

  it('warns at full storage', async () => {
    storage = { bytes: 1000, quotaBytes: 1000 }
    mount()
    expect(await screen.findByTestId('storage-alert')).toBeTruthy()
  })

  it('stays quiet at 89% storage', async () => {
    storage = { bytes: 890, quotaBytes: 1000 }
    mount()
    await screen.findByRole('link', { name: /阿达/ })
    await waitFor(() => expect(document.querySelector('[data-storage="ready"]')).toBeTruthy())
    expect(screen.queryByTestId('storage-alert')).toBeNull()
  })

  it('shows the admin links only to admins', async () => {
    mount()
    await screen.findByRole('link', { name: /阿达/ })
    expect(screen.queryByRole('link', { name: '管理后台' })).toBeNull()

    cleanup()
    user = { ...user!, role: 'admin' }
    mount()
    expect((await screen.findByRole('link', { name: '管理后台' })).getAttribute('href')).toBe('/admin')
    expect(screen.getByRole('link', { name: '噜噜管理' }).getAttribute('href')).toBe('/admin/pets')
  })

  it('logs out when tapping the row', async () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: '退出登录' }))
    await waitFor(() => expect(logouts).toBe(1))
  })

  it('switches the theme from the display settings', async () => {
    mount()
    fireEvent.click(screen.getByRole('link', { name: '设置' }))
    fireEvent.click(await screen.findByRole('button', { name: '显示' }))
    fireEvent.click(screen.getByRole('radio', { name: '深色' }))
    expect(localStorage.getItem('atelier-theme')).toBe('dark')
  })

  it('opens the settings page from the me page', async () => {
    mount()
    fireEvent.click(screen.getByRole('link', { name: '设置' }))
    expect(await screen.findByRole('button', { name: '关于我' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '连接器' })).toBeTruthy()
  })
  it('goes back to the me page on phones and to the chat on desktop', () => {
    mount('/tasks', <TasksPage />)
    expect(screen.getByLabelText('返回').getAttribute('href')).toBe('/me')
    expect(screen.getByLabelText('返回对话').getAttribute('href')).toBe('/')
  })
})
