// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { ThemeProvider } from '../src/lib/theme'
import { WorkspacePage } from '../src/pages/workspace'
import { setCacheOwner } from '../src/lib/query-cache'

// jsdom files cannot be read as buffers; hashing them is not what is under test.
vi.mock('../src/lib/upload-files', async (original) => ({
  ...(await original<typeof import('../src/lib/upload-files')>()),
  prepare: async (file: File) => ({ blob: file, name: file.name, transform: 'none', sha256: 'x' }),
}))

const ID = 'job-1'
const posts = vi.fn()
let failPosts = false
const seen: string[] = []
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

function stub(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
  seen.push(`${init?.method ?? 'GET'} ${url}`)
  if (url.endsWith('/api/auth/me?optional=1')) return Promise.resolve(json({ user: { id: 'u1', username: 'u1', role: 'member', displayName: 'u1' } }))
  if (url.endsWith('/api/agent')) return Promise.resolve(json({ agent: { mainChatId: 'main-1', name: '三花', state: 'idle', pet: { id: 'p1', name: '三花', portrait: '/p.png', portraitSmall: '/p.png' }, activePetId: 'p1', unread: 0 }, chats: [], tasks: [] }))
  if (url.endsWith('/api/agent/activity')) return Promise.resolve(json({ roundId: null, steps: [], tasks: [], batch: null, quota: null, updatedAt: new Date().toISOString() }))
  if (url.endsWith('/api/mint/pets')) return Promise.resolve(json({ pets: [{ id: 'p1', name: '三花', portrait: '/p.png', clips: [] }] }))
  if (url.endsWith('/api/profile')) return Promise.resolve(json({ profile: {} }))
  if (url.endsWith('/api/notifications?limit=50')) return Promise.resolve(json({ unread: 0, notifications: [] }))
  if (url.endsWith('/api/contacts')) return Promise.resolve(json({ contacts: [], requests: [], groups: [] }))
  if (url.endsWith('/api/dms')) return Promise.resolve(json({ dms: [] }))
  if (url.includes('/api/groups')) return Promise.resolve(json({ groups: [] }))
  if (url.endsWith('/healthz')) return Promise.resolve(json({ draining: false }))
  if (url.endsWith('/api/projects')) return Promise.resolve(json({ projects: [] }))
  if (url.endsWith('/api/templates')) return Promise.resolve(json({ templates: [{ id: 'tp1', title: '整理数据表', description: '洗一遍', prompt: '帮我整理这张表', slot: '数据表', icon: null, builtin: true, public: true, uses: 0, owner: null, createdAt: new Date().toISOString() }] }))
  if (url.includes('/files/upload')) return Promise.resolve(json({ files: [{ path: 'uploads/d.csv' }] }))
  if (url.includes(`/api/tasks/${ID}/messages`) && init?.method === 'POST') {
    posts(JSON.parse(String(init.body)))
    if (failPosts) return Promise.resolve(new Response(JSON.stringify({ error: 'boom' }), { status: 500, headers: { 'content-type': 'application/json' } }))
    return Promise.resolve(json({ messageId: 'm1' }))
  }
  if (url.endsWith('/api/tasks') || url.includes('/api/tasks?')) return Promise.resolve(json({ tasks: [{ id: ID, kind: 'task', title: '一件事', status: 'done', mine: true, createdAt: new Date().toISOString() }] }))
  if (url.includes(`/api/tasks/${ID}`) && url.includes('/events/history')) return Promise.resolve(json({ events: [], lastSeq: 0 }))
  if (url.includes(`/api/tasks/${ID}`) && url.includes('/events?')) {
    const body = new ReadableStream<Uint8Array>({ start: (controller) => controller.enqueue(new TextEncoder().encode(': ready\n\n')) })
    return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
  }
  if (url.includes(`/api/tasks/${ID}`) && init?.method !== 'POST') return Promise.resolve(json({ task: { id: ID, kind: 'task', status: 'done', mine: true }, canEdit: true, messages: [], liveFrom: 0, lastSeq: 0 }))
  return Promise.resolve(json({}))
}

beforeEach(() => {
  posts.mockReset()
  failPosts = false
  setCacheOwner('u1')
  sessionStorage.clear()
  URL.createObjectURL ??= () => ''
  URL.revokeObjectURL ??= () => undefined
  vi.stubGlobal('fetch', vi.fn(stub))
  window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  globalThis.IntersectionObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof IntersectionObserver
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

function mount() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ThemeProvider>
        <TooltipProvider>
          <MemoryRouter initialEntries={[`/t/${ID}`]}>
            <Routes>
              <Route path="/t/:taskId" element={<WorkspacePage />} />
            </Routes>
          </MemoryRouter>
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

async function openTemplateWithFile(container: HTMLElement, { keepWords = false } = {}): Promise<HTMLButtonElement> {
  fireEvent.click(await screen.findByRole('button', { name: /整理数据表/ }))
  await waitFor(() => expect(container.querySelector('input[type="file"]:not([multiple])')).not.toBeNull())
  fireEvent.change(container.querySelector('input[type="file"]:not([multiple])')!, { target: { files: [new File(['x'], 'd.csv')] } })
  const send = (await screen.findByRole('button', { name: '发送' })) as HTMLButtonElement
  await waitFor(() => expect(send.disabled).toBe(false))
  // The template's words fill the box; once they are saved as a draft the account is known.
  await waitFor(() => expect(stored('帮我整理这张表')).toBe(true))
  if (!keepWords) {
    // Nothing typed: the file alone has to be enough to send.
    fireEvent.change(screen.getByRole('textbox', { name: /消息/ }), { target: { value: '' } })
    await waitFor(() => expect(send.disabled).toBe(false))
  }
  return send
}


/** True once some value in sessionStorage holds the text: the draft was saved, so the account is known. */
function stored(text: string): boolean {
  for (let i = 0; i < sessionStorage.length; i += 1) {
    if (sessionStorage.getItem(sessionStorage.key(i)!)?.includes(text)) return true
  }
  return false
}

// The box is built again when the page leaves its start layout, so look the button up each time.
const sendButton = () => screen.getByRole('button', { name: '发送' }) as HTMLButtonElement
const attachmentsOf = (call: number) => (posts.mock.calls[call] as unknown as [{ attachments?: string[] }])[0].attachments

describe('the task page and the file a template asks for', () => {
  it('sends with the file alone, and the slot is spent: the send button goes grey', async () => {
    const { container } = mount()
    const send = await openTemplateWithFile(container)
    fireEvent.click(send)
    await waitFor(() => expect(posts, seen.filter((line) => !line.startsWith('GET')).join('\n')).toHaveBeenCalledTimes(1), { timeout: 4000 })
    expect(attachmentsOf(0)).toEqual(['uploads/d.csv'])
    await waitFor(() => expect(sendButton().disabled).toBe(true))
  })

  it('a send that failed does not drag the template file into the next line', async () => {
    failPosts = true
    const { container } = mount()
    const send = await openTemplateWithFile(container)
    fireEvent.click(send)
    await waitFor(() => expect(posts).toHaveBeenCalledTimes(1), { timeout: 4000 })
    // The bubble owns the file now: the box is back to plain.
    await waitFor(() => expect(sendButton().disabled).toBe(true))
    failPosts = false
    fireEvent.change(screen.getByRole('textbox', { name: /消息/ }), { target: { value: '另一件事' } })
    fireEvent.click(sendButton())
    await waitFor(() => expect(posts).toHaveBeenCalledTimes(2), { timeout: 4000 })
    expect(attachmentsOf(1) ?? []).toEqual([])
  })

  it('the first line of an empty task that fails stays on the page as a failed line, and resending carries the words and the file', async () => {
    failPosts = true
    const { container } = mount()
    const send = await openTemplateWithFile(container, { keepWords: true })
    fireEvent.click(send)
    await waitFor(() => expect(posts).toHaveBeenCalledTimes(1), { timeout: 4000 })
    const first = (posts.mock.calls[0] as unknown as [{ text?: string }])[0].text
    // The template's own words went out with the file; an empty string here would prove nothing.
    expect(first ?? '').not.toBe('')
    failPosts = false
    fireEvent.keyDown(await screen.findByRole('button', { name: /没发出去/ }), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitem', { name: /重新发送/ }))
    await waitFor(() => expect(posts).toHaveBeenCalledTimes(2), { timeout: 4000 })
    expect((posts.mock.calls[1] as unknown as [{ text?: string }])[0].text).toBe(first)
    expect(attachmentsOf(1)).toEqual(['uploads/d.csv'])
    // The box was built again for the list layout; the template's words must not come back into it.
    expect((screen.getByRole('textbox', { name: /消息/ }) as HTMLTextAreaElement).value).toBe('')
  })
})
