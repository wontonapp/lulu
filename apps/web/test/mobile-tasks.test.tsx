// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BrowserRouter, Link, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TasksPage } from '../src/features/agents/tasks-page'
import { MessagesPage } from '../src/features/notifications/messages-page'

import { findBack, findLinkTo, linkTo } from './find'

vi.mock('../src/lib/query-cache', () => ({ useCacheVerified: () => true }))

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const task = (id: string, status: string) => ({ id, kind: 'task', title: `title-${id}`, status, updatedAt: '2026-12-08T10:00:00.000Z', unread: false })

let tasks: ReturnType<typeof task>[] = []
/** Rows the first answer leaves out; the full list has them. */
let older: ReturnType<typeof task>[] = []
let agentDown = false
let agentAnswers = 0
let noticesUnread = 0
let noticeAnswers = 0

function stub(input: RequestInfo | URL): Promise<Response> {
  const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
  if (url.includes('/api/agent/all')) return Promise.resolve(json({ chats: [], tasks: [...tasks, ...older] }))
  if (url.endsWith('/api/agent')) {
    agentAnswers += 1
    return Promise.resolve(agentDown ? json({ error: { code: 'upstream_error', message: 'down' } }, 502) : json({ chats: [], tasks, taskCount: tasks.length + older.length }))
  }
  if (url.includes('/api/notifications')) {
    noticeAnswers += 1
    return Promise.resolve(json({ unread: noticesUnread, notifications: [] }))
  }
  if (url.endsWith('/api/contacts')) return Promise.resolve(json({ contacts: [], requests: [], outgoing: [], blockedBy: [], me: null }))
  return Promise.resolve(json({ dms: [], groups: [] }))
}

beforeEach(() => {
  tasks = []
  older = []
  agentDown = false
  agentAnswers = 0
  noticesUnread = 0
  noticeAnswers = 0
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

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>
}

const where = (): string => screen.getByTestId('where').textContent ?? ''

/** A fresh tab on `path`: nothing of ours behind it. */
function mount(path: string) {
  window.history.replaceState(null, '', path)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Link to="/tasks">to-tasks</Link>} />
          <Route path="/messages" element={<MessagesPage />} />
          <Route path="/tasks" element={<TasksPage />} />
          <Route path="/t/:taskId" element={<div data-opened-task />} />
        </Routes>
        <Where />
      </BrowserRouter>
    </QueryClientProvider>,
  )
}

const rows = (container: HTMLElement): string[] => [...container.querySelectorAll('[data-task-row]')].map((row) => row.getAttribute('data-task-row')!)

describe('tasks on a phone', () => {
  it('lists the task that waits for an answer on the messages page and opens it', async () => {
    tasks = [task('done-1', 'done'), task('ask-1', 'waiting_user')]
    const { container } = mount('/messages')
    await waitFor(() => expect(rows(container)).toEqual(['ask-1', 'done-1']))
    fireEvent.click(container.querySelector('[data-task-row="ask-1"]')!)
    expect(container.querySelector('[data-opened-task]')).not.toBeNull()
  })

  it('keeps the messages page to a few tasks and leads to all of them', async () => {
    tasks = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => task(id, 'done')).concat(task('live', 'running'))
    const { container } = mount('/messages')
    await waitFor(() => expect(rows(container).length).toBeGreaterThan(0))
    expect(rows(container).length).toBeLessThan(tasks.length)
    expect(rows(container)[0]).toBe('live')
    fireEvent.click(linkTo('/tasks')!)
    await waitFor(() => expect(rows(container)).toHaveLength(tasks.length))
    expect(rows(container)[0]).toBe('live')
  })

  it.each([[0], [3]])('leads to the notices from the messages page, carrying the unread count (%i unread)', async (count) => {
    noticesUnread = count
    mount('/messages')
    const entry = await findLinkTo('/notifications')
    if (count === 0) {
      await waitFor(() => expect(noticeAnswers).toBeGreaterThan(0))
      await new Promise((done) => setTimeout(done, 20))
      expect(entry.textContent).not.toMatch(/\d/)
    } else {
      await waitFor(() => expect(entry.textContent).toContain(String(count)))
    }
    fireEvent.click(entry)
    expect(where()).toBe('/notifications')
  })

  it('lists no task but offers a new one when nothing was started', async () => {
    const { container } = mount('/messages')
    await findLinkTo('/contacts')
    await waitFor(() => expect(agentAnswers).toBeGreaterThan(0))
    // Let the answer reach the page before looking for what must not be there.
    await new Promise((done) => setTimeout(done, 20))
    expect(rows(container)).toEqual([])
    expect(screen.getByRole('button', { name: /新建/ })).toBeTruthy()
  })

  it('says the list did not load, keeps the cause folded away and loads on retry', async () => {
    agentDown = true
    const { container } = mount('/tasks')
    const controls = await waitFor(() => {
      const found = [...container.querySelectorAll<HTMLElement>('[data-error-state] button')]
      expect(found.length).toBeGreaterThan(0)
      return found
    })
    expect(rows(container)).toEqual([])
    expect(container.textContent).not.toContain('upstream_error')
    agentDown = false
    tasks = [task('ask-1', 'waiting_user')]
    // One of the controls asks again; which one is the retry is the page's business.
    for (const control of controls) {
      if (!control.isConnected) break
      fireEvent.click(control)
      await new Promise((done) => setTimeout(done, 20))
    }
    await waitFor(() => expect(rows(container)).toEqual(['ask-1']))
  })

  it('lists the tasks the first answer left out', async () => {
    tasks = [task('new-1', 'done')]
    older = [task('old-1', 'done'), task('old-2', 'done')]
    const { container } = mount('/tasks')
    await waitFor(() => expect(rows(container)).toEqual(['new-1', 'old-1', 'old-2']))
  })

  it('goes back to the messages page when opened by its address', async () => {
    mount('/tasks')
    fireEvent.click(await findBack())
    await waitFor(() => expect(where()).toBe('/messages'))
  })

  it('goes back to the page it was opened from', async () => {
    mount('/')
    fireEvent.click(await findLinkTo('/tasks'))
    await waitFor(() => expect(where()).toBe('/tasks'))
    fireEvent.click(await findBack())
    await waitFor(() => expect(where()).toBe('/'))
  })
})
