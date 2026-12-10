// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BrowserRouter, Route, Routes } from 'react-router'
import { Toaster } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TasksPage } from '../src/features/agents/tasks-page'

vi.mock('../src/lib/query-cache', () => ({ useCacheVerified: () => true }))

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

interface Chat { id: string; title: string; updatedAt: string; pinned: boolean; archived: boolean }
type Asked = { method: string; id: string; body: Record<string, unknown> }

/** The server: what it holds, what it was asked, and how many of the next writes it refuses. */
const server = { chats: [] as Chat[], asked: [] as Asked[], refuse: 0 }

const listed = (archived: boolean): Chat[] =>
  server.chats.filter((chat) => chat.archived === archived).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt))

async function stub(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
  const method = init?.method ?? 'GET'
  const task = /\/api\/tasks\/([^/?]+)$/.exec(url)
  if (task && method !== 'GET') {
    const id = decodeURIComponent(task[1]!)
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
    server.asked.push({ method, id, body })
    if (server.refuse > 0) {
      server.refuse -= 1
      return json({ error: { code: 'upstream_error', message: 'down' } }, 502)
    }
    if (method === 'DELETE') server.chats = server.chats.filter((chat) => chat.id !== id)
    else server.chats = server.chats.map((chat) => (chat.id === id ? { ...chat, ...body } : chat))
    return json({})
  }
  if (url.includes('/api/agent/chats')) return json({ chats: listed(url.includes('archived=1')).map((chat) => ({ ...chat, kind: 'side', status: 'done', unread: false })) })
  if (url.includes('/api/agent/all')) return json({ chats: [], tasks: [] })
  if (url.endsWith('/api/agent')) {
    const chats = listed(false)
    return json({ chats: chats.map((chat) => [chat.id, 'side', chat.title, 'done', chat.updatedAt, false, null, chat.pinned]), tasks: [], chatCount: chats.length, taskCount: 0 })
  }
  if (url.endsWith('/api/contacts')) return json({ contacts: [], requests: [], outgoing: [], blockedBy: [], me: null })
  return json({ dms: [], groups: [] })
}

const chat = (id: string, minute: number): Chat => ({ id, title: `title-${id}`, updatedAt: `2026-12-08T10:${String(minute).padStart(2, '0')}:00.000Z`, pinned: false, archived: false })

beforeEach(() => {
  server.chats = [chat('old', 1), chat('mid', 2), chat('new', 3)]
  server.asked = []
  server.refuse = 0
  vi.stubGlobal('fetch', vi.fn(stub))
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
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function mount(path: string) {
  window.history.replaceState(null, '', path)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <Routes>
          <Route path="/tasks" element={<TasksPage />} />
          <Route path="*" element={<div />} />
        </Routes>
      </BrowserRouter>
      <Toaster />
    </QueryClientProvider>,
  )
}

/** The control that folds the archived chats out under the list, and what it unfolds. */
const archivedToggle = (): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('button[aria-controls]')].find((button) => !button.hasAttribute('aria-haspopup'))
const archivedBox = (): HTMLElement | null => {
  const id = archivedToggle()?.getAttribute('aria-controls')
  return id ? document.getElementById(id) : null
}

/** Side chats in the list, or in the archived fold, top to bottom. */
const order = (archived = false): string[] =>
  [...document.querySelectorAll<HTMLAnchorElement>('a[href^="/side/"]')]
    .filter((link) => (archivedBox()?.contains(link) ?? false) === archived)
    .map((link) => link.getAttribute('href')!.slice('/side/'.length))
const shows = (ids: string[], archived = false) => waitFor(() => expect(order(archived)).toEqual(ids))

async function openArchived(): Promise<void> {
  const toggle = await waitFor(() => {
    const found = archivedToggle()
    if (!found) throw new Error('no archived fold')
    return found
  })
  if (toggle.getAttribute('aria-expanded') !== 'true') fireEvent.click(toggle)
}

async function openMenu(id: string): Promise<HTMLElement[]> {
  const row = document.querySelector(`a[href="/side/${id}"]`)!.parentElement!
  fireEvent.keyDown(row.querySelector('[aria-haspopup="menu"]')!, { key: 'Enter' })
  return screen.findAllByRole('menuitem')
}

type Action = 'pin' | 'archive' | 'delete'

/**
 * Tells the menu entries apart by what each one does to a throwaway chat, so
 * the tests name neither the labels nor the order.
 */
async function legend(archived: boolean): Promise<Partial<Record<Action, number>> & { confirm: number }> {
  const found: Partial<Record<Action, number>> & { confirm: number } = { confirm: -1 }
  const fresh = async (): Promise<void> => {
    cleanup()
    server.chats = [{ ...chat('probe', 1), archived }]
    server.asked = []
    mount('/tasks')
    if (archived) await openArchived()
    await shows(['probe'], archived)
  }
  const happened = (check: () => boolean): Promise<boolean> => waitFor(() => { if (!check()) throw new Error('not yet') }, { timeout: 200 }).then(() => true, () => false)
  await fresh()
  const count = (await openMenu('probe')).length
  for (let index = 0; index < count; index++) {
    await fresh()
    fireEvent.click((await openMenu('probe'))[index]!)
    if (await happened(() => screen.queryByRole('alertdialog') !== null)) {
      found.delete = index
      const buttons = screen.getByRole('alertdialog').querySelectorAll('button').length
      for (let at = 0; at < buttons && found.confirm < 0; at++) {
        if (at > 0) {
          await fresh()
          fireEvent.click((await openMenu('probe'))[index]!)
        }
        fireEvent.click([...(await screen.findByRole('alertdialog')).querySelectorAll('button')][at]!)
        if (await happened(() => server.asked.some((one) => one.method === 'DELETE'))) found.confirm = at
      }
    } else if (await happened(() => server.asked.length > 0)) {
      const body = server.asked[0]!.body
      if ('pinned' in body) found.pin = index
      if ('archived' in body) found.archive = index
    }
  }
  cleanup()
  server.chats = [chat('old', 1), chat('mid', 2), chat('new', 3)]
  server.asked = []
  return found
}

async function choose(id: string, index: number | undefined): Promise<void> {
  if (index === undefined) throw new Error('the menu has no such action')
  fireEvent.click((await openMenu(id))[index]!)
}

async function confirmDelete(at: number): Promise<void> {
  fireEvent.click([...(await screen.findByRole('alertdialog')).querySelectorAll('button')][at]!)
}

describe('side chat actions', () => {
  it('moves a pinned chat to the top and back when unpinned', async () => {
    const menu = await legend(false)
    mount('/tasks')
    await shows(['new', 'mid', 'old'])

    await choose('old', menu.pin)
    await shows(['old', 'new', 'mid'])
    await waitFor(() => expect(server.asked).toEqual([{ method: 'PATCH', id: 'old', body: { pinned: true } }]))

    await choose('old', menu.pin)
    await shows(['new', 'mid', 'old'])
    await waitFor(() => expect(server.asked.at(-1)).toEqual({ method: 'PATCH', id: 'old', body: { pinned: false } }))
  })

  it('takes a refused pin back and offers to try again', async () => {
    const menu = await legend(false)
    mount('/tasks')
    await shows(['new', 'mid', 'old'])
    server.refuse = 1
    const before = new Set(document.querySelectorAll('button'))

    await choose('old', menu.pin)
    await waitFor(() => expect(server.asked).toHaveLength(1))
    await shows(['new', 'mid', 'old'])

    const retry = await waitFor(() => {
      const fresh = [...document.querySelectorAll('button')].filter((button) => !before.has(button) && button.textContent)
      if (fresh.length === 0) throw new Error('no retry offered')
      return fresh
    })
    for (const button of retry) {
      if (server.asked.length > 1) break
      fireEvent.click(button)
    }
    await waitFor(() => expect(server.asked).toHaveLength(2))
    await shows(['old', 'new', 'mid'])
  })

  it('takes an archived chat off the list, shows it in the archived fold and brings it back', async () => {
    const menu = await legend(false)
    const archivedMenu = await legend(true)
    mount('/tasks')
    await shows(['new', 'mid', 'old'])

    await choose('mid', menu.archive)
    await shows(['new', 'old'])
    await waitFor(() => expect(server.asked).toEqual([{ method: 'PATCH', id: 'mid', body: { archived: true } }]))

    await openArchived()
    await shows(['mid'], true)

    await choose('mid', archivedMenu.archive)
    await shows([], true)
    await waitFor(() => expect(server.asked.at(-1)).toEqual({ method: 'PATCH', id: 'mid', body: { archived: false } }))
    await shows(['new', 'mid', 'old'])
  })

  it('puts a chat back when archiving is refused', async () => {
    const menu = await legend(false)
    mount('/tasks')
    await shows(['new', 'mid', 'old'])
    server.refuse = 1

    await choose('mid', menu.archive)
    await waitFor(() => expect(server.asked).toHaveLength(1))
    await shows(['new', 'mid', 'old'])
  })

  it('deletes only after the confirmation, and not when it is dismissed', async () => {
    const menu = await legend(false)
    mount('/tasks')
    await shows(['new', 'mid', 'old'])

    await choose('new', menu.delete)
    fireEvent.keyDown(await screen.findByRole('alertdialog'), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(server.asked).toEqual([])
    expect(order()).toEqual(['new', 'mid', 'old'])

    await choose('new', menu.delete)
    await confirmDelete(menu.confirm)
    await shows(['mid', 'old'])
    expect(server.asked).toEqual([{ method: 'DELETE', id: 'new', body: {} }])
  })

  it('keeps the chat and the question open when deleting fails, then deletes on retry', async () => {
    const menu = await legend(false)
    mount('/tasks')
    await shows(['new', 'mid', 'old'])
    server.refuse = 1

    await choose('new', menu.delete)
    const dialog = await screen.findByRole('alertdialog')
    const before = new Set(dialog.querySelectorAll('button'))
    await confirmDelete(menu.confirm)
    await waitFor(() => expect(server.asked).toHaveLength(1))
    expect(order()).toEqual(['new', 'mid', 'old'])

    const retry = await waitFor(() => {
      const fresh = [...screen.getByRole('alertdialog').querySelectorAll('button')].filter((button) => !before.has(button))
      if (fresh.length === 0) throw new Error('no retry offered')
      return fresh
    })
    for (const button of retry) {
      if (server.asked.length > 1) break
      fireEvent.click(button)
    }
    await shows(['mid', 'old'])
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('deletes from the archived list', async () => {
    const archivedMenu = await legend(true)
    server.chats = [{ ...chat('gone', 1), archived: true }, chat('kept', 2)]
    mount('/tasks')
    await openArchived()
    await shows(['gone'], true)

    await choose('gone', archivedMenu.delete)
    await confirmDelete(archivedMenu.confirm)
    await shows([], true)
    expect(server.chats.map((one) => one.id)).toEqual(['kept'])
  })
})
