// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MobileTabs } from '../src/features/agents/shell'
import { MePage } from '../src/features/me/me-page'
import { AppShell } from '../src/features/shell/app-shell'
import { LuluQuotaPage } from '../src/features/lulu/lulu-sections'
import { SettingsDisplayPage, SettingsPage } from '../src/features/settings/settings-page'
import { AppShellPage } from '../src/features/apps/app-shell'
import { TooltipProvider } from '../src/components/ui/tooltip'
import { ThemeProvider } from '../src/lib/theme'
import type { User } from '../src/lib/types'
import { setCacheOwner } from '../src/lib/query-cache'

import { findLinkTo, linkTo } from './find'

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
let user: User | null = null
let tasks: { id: string; status: string }[] = []
let storage = { bytes: 100, quotaBytes: 1000 }
let suggestHistory = true
let logouts = 0
let apps: (() => Response) | null = null
Element.prototype.scrollTo = (() => undefined) as Element['scrollTo']

function stub(input: RequestInfo | URL): Promise<Response> {
  const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
  if (url.includes('/api/profile')) {
    return Promise.resolve(json({ profile: { name: '', occupation: '', reply: '', timezone: '', defaultTimezone: 'Asia/Shanghai', memoryEnabled: true, cardIntro: '', humanButton: 'all', suggestFollowups: true, suggestHistory, suggestAutocomplete: false } }))
  }
  if (url.includes('/api/auth/me')) return Promise.resolve(json({ user }))
  if (url.endsWith('/api/agent')) return Promise.resolve(json({ agent: { name: '小白', pet: { id: 'p1', name: '小白', portrait: null, portraitSmall: null } }, tasks }))
  if (url.endsWith('/api/storage/usage')) return Promise.resolve(json(storage))
  if (url.endsWith('/api/auth/logout')) {
    logouts += 1
    return Promise.resolve(json({}))
  }
  if (url.endsWith('/api/apps')) return Promise.resolve(apps ? apps() : new Response('Not Found', { status: 404 }))
  if (url.includes('/api/contacts')) return Promise.resolve(json({ contacts: [], requests: [], groups: [] }))
  if (url.includes('/api/dms')) return Promise.resolve(json({ dms: [] }))
  if (url.includes('/api/tasks')) return Promise.resolve(json({ tasks: [] }))
  return Promise.resolve(json({}))
}

beforeEach(() => {
  setCacheOwner('u1')
  user = { id: 'u1', username: 'ada', displayName: '阿达', role: 'member', quota: { maxConcurrentTasks: 3, maxStorageBytes: 1000 } }
  localStorage.clear()
  tasks = []
  suggestHistory = true
  storage = { bytes: 100, quotaBytes: 1000 }
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  logouts = 0
  apps = null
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
        <TooltipProvider>
        <MemoryRouter initialEntries={[entry]}>
          <Routes>
            <Route element={<AppShell warm={[]} />}>
              <Route path="/me" element={element} />
              <Route path="/app/:appId" element={<AppShellPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/settings/display" element={<SettingsDisplayPage />} />
              <Route path="/settings/quota" element={<LuluQuotaPage />} />
            </Route>
          </Routes>
        </MemoryRouter>
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  )
  return { client, view }
}
const hold = async (name: string) => {
  const card = within(screen.getByRole('list')).getByRole('link', { name: new RegExp(`^${name}`) })
  fireEvent.pointerDown(card, { isPrimary: true })
  await act(() => new Promise((done) => setTimeout(done, 600)))
  fireEvent.pointerUp(card)
  fireEvent.click(card)
}
const barLinks = () => Array.from(screen.getByRole('navigation').querySelectorAll('a')).map((link) => link.getAttribute('href'))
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
    mount('/settings', <SettingsPage />)
    expect(screen.queryByRole('navigation')).toBeNull()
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
  it('lists the pages as cards, with the lulu card first and the lulu pages no longer cards of their own', async () => {
    tasks = [
      { id: 't1', status: 'running' },
      { id: 't2', status: 'waiting_user' },
      { id: 't3', status: 'done' },
    ]
    mount()
    await screen.findByRole('link', { name: '文件' })
    const cards = screen.getByRole('list')
    expect(cards.querySelector('a')?.getAttribute('href')).toBe('/lulu')
    expect(linkTo('/settings/connect')).toBeNull()
    expect(linkTo('/scheduled')).toBeNull()
    expect(screen.queryByRole('link', { name: '我的噜噜' })).toBeNull()
    expect(screen.queryByRole('link', { name: '活动' })).toBeNull()
    expect(screen.getAllByRole('link', { name: '我的网页' }).some((link) => link.getAttribute('href') === '/pages')).toBe(true)
    expect(screen.getByRole('link', { name: '项目' }).getAttribute('href')).toBe('/projects')
    expect(screen.getByRole('link', { name: '文件' }).getAttribute('href')).toBe('/files')
    expect(screen.getByRole('link', { name: '悬赏' }).getAttribute('href')).toBe('/bounties')
    expect(screen.queryByRole('link', { name: 'Agent 设置' })).toBeNull()
  })

  it('keeps the usage meters out of the page', async () => {
    mount()
    await screen.findByRole('link', { name: '文件' })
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
    await screen.findByRole('link', { name: '文件' })
    await waitFor(() => expect(document.querySelector('[data-storage="ready"]')).toBeTruthy())
    expect(screen.queryByTestId('storage-alert')).toBeNull()
  })

  it('shows the admin links only to admins', async () => {
    mount()
    await screen.findByRole('link', { name: '文件' })
    expect(screen.queryByRole('link', { name: '管理后台' })).toBeNull()

    cleanup()
    user = { ...user!, role: 'admin' }
    mount()
    expect((await screen.findByRole('link', { name: '管理后台' })).getAttribute('href')).toBe('/admin')
    expect(screen.getByRole('link', { name: '噜噜管理' }).getAttribute('href')).toBe('/admin/pets')
    expect(screen.getByRole('link', { name: '悬赏介入' }).getAttribute('href')).toBe('/admin/bounties')
  })

  it('keeps the account and the way out in the settings, and asks before signing out', async () => {
    mount()
    expect(screen.queryByRole('button', { name: '账号' })).toBeNull()
    fireEvent.click(linkTo('/settings')!)
    await findLinkTo('/settings/notifications')
    // The lulu card on 我的 took the place of the account card.
    expect(screen.queryByRole('link', { name: /阿达/ })).toBeNull()
    expect(linkTo('/lulu')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '退出登录' }))
    const ask = await screen.findByRole('alertdialog')
    expect(logouts).toBe(0)
    fireEvent.click(within(ask).getByRole('button', { name: '退出' }))
    await waitFor(() => expect(logouts).toBe(1))
  })

  it('switches the theme from the display settings', async () => {
    mount()
    fireEvent.click(linkTo('/settings')!)
    fireEvent.click(await findLinkTo('/settings/display'))
    fireEvent.click(screen.getByRole('radio', { name: '深色' }))
    expect(localStorage.getItem('atelier-theme')).toBe('dark')
  })

  it('keeps the clear-history button when history hints are off', async () => {
    suggestHistory = false
    mount('/settings/display', <SettingsDisplayPage />)
    expect(await screen.findByRole('button', { name: '清空输入历史' })).toBeTruthy()
    await waitFor(() => expect(screen.getByRole('switch', { name: '按我说过的话提示' }).getAttribute('aria-checked')).toBe('false'))
  })

  it('has the settings as one of the cards and nothing above them', async () => {
    mount()
    const cards = await screen.findByRole('list')
    expect(cards.contains(linkTo('/settings'))).toBe(true)
    const outside = screen.getAllByRole('link').filter((link) => !cards.contains(link) && !screen.getByRole('navigation').contains(link))
    expect(outside).toEqual([])
    expect(screen.queryAllByRole('button').filter((button) => button.compareDocumentPosition(cards) & Node.DOCUMENT_POSITION_FOLLOWING)).toEqual([])
  })

  it('opens the settings page from the me page', async () => {
    mount()
    fireEvent.click(linkTo('/settings')!)
    expect(await findLinkTo('/settings/notifications')).toBeTruthy()
    expect(linkTo('/settings/display')).toBeTruthy()
    expect(linkTo('/settings/data')).toBeTruthy()
    // What belongs to the lulu lives on the lulu page, not here.
    for (const href of ['/settings/profile', '/memory', '/settings/models', '/settings/quota', '/settings/display-rules', '/settings/connect']) expect(linkTo(href)).toBeNull()
  })
})

describe('the lulu card', () => {
  it('opens the lulu page and can be held into the tab bar like any card', async () => {
    mount()
    const card = await findLinkTo('/lulu')
    expect(screen.getByRole('list').contains(card)).toBe(true)
    fireEvent.pointerDown(card, { isPrimary: true })
    await act(() => new Promise((done) => setTimeout(done, 600)))
    fireEvent.pointerUp(card)
    fireEvent.click(card)
    expect(barLinks()).toEqual(['/messages', '/', '/lulu', '/me'])
    // The bar slot is a Kubai icon, not the lulu's picture: that is the 对话 slot's.
    const slot = screen.getByRole('navigation').querySelector('a[href="/lulu"]')!
    expect(slot.querySelector('svg')).toBeTruthy()
    expect(slot.querySelector('[role="img"], img')).toBeNull()
  })
})

describe('the cards', () => {
  it('narrows to the cards whose name has the searched word', async () => {
    mount()
    await screen.findByRole('link', { name: '文件' })
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '网页' } })
    expect(screen.getByRole('link', { name: '我的网页' })).toBeTruthy()
    expect(screen.queryByRole('link', { name: '文件' })).toBeNull()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } })
    expect(screen.getByRole('link', { name: '文件' })).toBeTruthy()
  })

  it('finds the lulu card by the name it shows', async () => {
    mount()
    await screen.findByRole('link', { name: '文件' })
    await waitFor(() => expect(within(screen.getByRole('list')).getAllByRole('link').some((link) => link.textContent?.includes('小白'))).toBe(true))
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '小白' } })
    const left = within(screen.getByRole('list')).getAllByRole('link')
    expect(left.map((link) => link.getAttribute('href'))).toEqual(['/lulu'])
  })

  it('puts a held card in the tab bar and takes it back on the next hold', async () => {
    mount()
    await screen.findByRole('link', { name: '文件' })
    await hold('文件')
    expect(barLinks()).toEqual(['/messages', '/', '/files', '/me'])
    // The hold did not open the card.
    expect(screen.getByRole('searchbox')).toBeTruthy()
    await hold('文件')
    expect(barLinks()).toEqual(['/messages', '/', '/me'])
  })

  it('keeps one pinned card: the next one replaces it', async () => {
    mount()
    await screen.findByRole('link', { name: '文件' })
    await hold('文件')
    await hold('项目')
    expect(barLinks()).toEqual(['/messages', '/', '/projects', '/me'])
  })

  it('remembers the pinned card on the next visit', async () => {
    mount()
    await screen.findByRole('link', { name: '文件' })
    await hold('文件')
    cleanup()
    mount()
    await waitFor(() => expect(barLinks()).toEqual(['/messages', '/', '/files', '/me']))
  })

  it('does not pin on a tap or when the finger scrolls away', async () => {
    mount()
    const card = await screen.findByRole('link', { name: '文件' })
    fireEvent.pointerDown(card, { isPrimary: true, clientX: 10, clientY: 10 })
    fireEvent.pointerMove(card, { clientX: 10, clientY: 80 })
    await act(() => new Promise((done) => setTimeout(done, 600)))
    fireEvent.pointerUp(card)
    expect(barLinks()).toEqual(['/messages', '/', '/me'])
  })

  it('shows the apps the server lists beside the built-in cards', async () => {
    apps = () => json({ apps: [{ id: 'studio', name: '创作工坊', icon: 'studio', url: null }, { id: 'voice', name: '音色克隆', icon: 'voice', url: 'https://voice.example/', status: 'down' }] })
    mount()
    expect((await screen.findByRole('link', { name: '创作工坊' })).getAttribute('href')).toBe('/app/studio')
    const down = screen.getByRole('link', { name: /音色克隆/ })
    expect(down.getAttribute('href')).toBe('https://voice.example/')
    expect(within(down).getByText('没起来')).toBeTruthy()
    expect(within(screen.getByRole('link', { name: '创作工坊' })).queryByText('没起来')).toBeNull()
    expect(screen.getByRole('link', { name: '文件' })).toBeTruthy()
  })

  it('shows only the built-in cards on a server without the apps route', async () => {
    mount()
    await screen.findByRole('link', { name: '文件' })
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).endsWith('/api/apps'))).toBe(true))
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
  })

  it('says so when the apps could not be loaded and loads them on retry', async () => {
    apps = () => new Response(JSON.stringify({ error: { code: 'internal', message: 'boom' } }), { status: 500, headers: { 'content-type': 'application/json' } })
    mount()
    const retry = await screen.findByRole('button', { name: '重试' })
    apps = () => json({ apps: [{ id: 'studio', name: '创作工坊', icon: 'studio', url: null }] })
    fireEvent.click(retry)
    expect(await screen.findByRole('link', { name: '创作工坊' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
  })
})

describe('the cards at their edges', () => {
  it('drops a pinned app from the bar once the server no longer lists it', async () => {
    apps = () => json({ apps: [{ id: 'studio', name: '创作工坊', icon: 'studio', url: null }] })
    mount()
    await screen.findByRole('link', { name: '创作工坊' })
    await hold('创作工坊')
    expect(barLinks()).toEqual(['/messages', '/', '/app/studio', '/me'])
    cleanup()
    apps = () => json({ apps: [] })
    mount()
    await screen.findByRole('link', { name: '文件' })
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).endsWith('/api/apps'))).toBe(true))
    expect(barLinks()).toEqual(['/messages', '/', '/me'])
  })

  it('does not pin a held card on a wide screen, where there is no bar', async () => {
    localStorage.setItem('lulu.pinned-card', 'projects')
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia
    // Without the shell: its wide rail needs a signed-in agent, which this page does not.
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><ThemeProvider><TooltipProvider><MemoryRouter initialEntries={['/me']}><MePage /></MemoryRouter></TooltipProvider></ThemeProvider></QueryClientProvider>)
    await screen.findByRole('link', { name: '文件' })
    expect(screen.queryByLabelText('在底栏')).toBeNull()
    await hold('文件')
    expect(localStorage.getItem('lulu.pinned-card')).toBe('projects')
    expect(screen.queryByLabelText('在底栏')).toBeNull()
  })

  it('leaves the app list alone on a page that only carries the bar, unless an app is pinned', async () => {
    const asked = (): boolean => vi.mocked(fetch).mock.calls.some(([input]) => String(input).endsWith('/api/apps'))
    const bar = (): void => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/']}><MobileTabs active="chat" /></MemoryRouter></QueryClientProvider>)
    }
    localStorage.setItem('lulu.pinned-card', 'projects')
    bar()
    await screen.findByRole('link', { name: '项目' })
    expect(asked()).toBe(false)
    cleanup()
    localStorage.setItem('lulu.pinned-card', 'app:studio')
    bar()
    await waitFor(() => expect(asked()).toBe(true))
  })

  it('leaves the bar as it was when the browser refuses to keep the pin', async () => {
    mount()
    await screen.findByRole('link', { name: '文件' })
    const refuse = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('refused', 'QuotaExceededError')
    })
    await hold('文件')
    refuse.mockRestore()
    expect(barLinks()).toEqual(['/messages', '/', '/me'])
    expect(screen.queryByLabelText('在底栏')).toBeNull()
  })

  it('opens an app that lives at a path on this origin with a page load, not through the router', async () => {
    apps = () => json({ apps: [{ id: 'studio', name: '创作工坊', icon: 'studio', url: '/studio/' }, { id: 'odd', name: '怪地址', icon: 'x', url: '//elsewhere.example/x' }, { id: 'slash', name: '反斜杠地址', icon: 'x', url: '/\\elsewhere.example/x' }] })
    mount()
    const card = await screen.findByRole('link', { name: '创作工坊' })
    expect(card.getAttribute('href')).toBe('/studio/')
    // After React's root has had the click: the router must have left it alone, and jsdom must not try to load the page.
    let taken: boolean | null = null
    const stop = (event: MouseEvent): void => {
      taken = event.defaultPrevented
      event.preventDefault()
    }
    window.addEventListener('click', stop)
    fireEvent.click(card)
    window.removeEventListener('click', stop)
    expect(taken).toBe(false)
    // The router did not take the click: the page under it is still the cards.
    expect(screen.getByRole('searchbox')).toBeTruthy()
    expect(screen.getByRole('link', { name: '怪地址' }).getAttribute('href')).toBe('/app/odd')
    expect(screen.getByRole('link', { name: '反斜杠地址' }).getAttribute('href')).toBe('/app/slash')
  })

  it('does not open the card when the system menu cuts a touch hold short, and a right click keeps toggling', async () => {
    mount()
    const card = within(await screen.findByRole('list')).getByRole('link', { name: /^文件/ })
    fireEvent.pointerDown(card, { isPrimary: true, pointerType: 'touch' })
    fireEvent.contextMenu(card)
    fireEvent.pointerUp(card)
    fireEvent.click(card)
    // Still on the cards, and the hold counted.
    expect(screen.getByRole('searchbox')).toBeTruthy()
    expect(barLinks()).toEqual(['/messages', '/', '/files', '/me'])

    fireEvent.contextMenu(card)
    expect(barLinks()).toEqual(['/messages', '/', '/me'])
    fireEvent.contextMenu(card)
    expect(barLinks()).toEqual(['/messages', '/', '/files', '/me'])
  })

  it('lights the pinned slot, not the cards, on a pinned page that carries the bar', async () => {
    localStorage.setItem('lulu.pinned-card', 'files')
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/files']}><MobileTabs active="me" /></MemoryRouter></QueryClientProvider>)
    const pinned = await screen.findByRole('link', { name: '文件' })
    expect(pinned.getAttribute('aria-current')).toBe('page')
    expect(meTab().getAttribute('aria-current')).toBeNull()
  })
})

describe('the app shell', () => {
  it('says an app without a register is not installed', () => {
    mount('/app/gen-studio')
    expect(screen.getByText('这个应用没有安装')).toBeTruthy()
    expect(screen.getByText('装成插件后会出现在这里。')).toBeTruthy()
  })
})
