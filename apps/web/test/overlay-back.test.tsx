// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { BrowserRouter, Link, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { BackButton } from '../src/components/page-header'
import { TooltipProvider } from '../src/components/ui/tooltip'
import { useBack } from '../src/lib/back'
import { WorkspaceMobile } from '../src/pages/workspace-mobile'
import { ThemeProvider } from '../src/lib/theme'
import { setCacheOwner } from '../src/lib/query-cache'
import { dropKept } from '../src/lib/kept'

import { backButtons } from './find'

const page = {
  data: {
    id: 'p1',
    title: '周报',
    taskId: 't1',
    version: 1,
    createdAt: 0,
    updatedAt: 0,
    kind: 'page',
    versionCount: 1,
    shareToken: null,
    versions: [{ version: 1, createdAt: 0 }],
    capabilities: { db: false, user: false, sample: false, artifact: true, assets: false, downloads: false, permissions: false, comments: false, network: false, networkOrigins: [] },
    viewer: { id: 'u1', level: 'owner', isOwner: true, canEdit: true },
    grants: [],
  },
  refetch: vi.fn(async () => ({})),
}
vi.mock('../src/features/pages/data', () => ({
  usePage: () => page,
  usePageActions: () => ({
    preview: { mutateAsync: async () => 'http://preview.local/p/x', isPending: false },
    rename: { mutate: vi.fn(), isPending: false },
    remove: { mutate: (_: unknown, options?: { onSuccess?: () => void }) => options?.onSuccess?.(), isPending: false },
    restore: { mutate: vi.fn(), isPending: false },
    share: { mutate: vi.fn(), isPending: false },
    revoke: { mutate: vi.fn(), isPending: false },
  }),
  useGrants: () => ({ data: [] }),
  usePageDiff: () => ({ isPending: false, isError: false, data: { files: [] } }),
  useGrantActions: () => ({ grant: { mutateAsync: vi.fn(), isPending: false }, revoke: { mutateAsync: vi.fn(), isPending: false } }),
}))
vi.mock('../src/features/pages/page-shell', () => ({ PageShell: () => <div data-testid="shell" /> }))
vi.mock('../src/lib/preview', () => ({ previewSrc: (url: string) => url, usePreviewOrigin: () => 'http://preview.local' }))

const { AttachmentChip } = await import('../src/features/chat/attachment-chip')
const { AgentPage } = await import('../src/features/agents/agent-page')
const { CatalogInstallPage } = await import('../src/features/connect/install-page')
const { DeliverablePreview } = await import('../src/features/share/deliverable-preview')
const { PagePanel } = await import('../src/features/pages/page-panel')

const MAIN = 'main-1'
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const at = new Date(Date.UTC(2026, 11, 1)).toISOString()

const BUBBLES = [
  { id: 'b1', roundId: 'r1', type: 'deliverable', text: '周报.docx', deliverableId: 'd1', deliverable: { id: 'd1', name: '周报.docx', path: '', size: 10, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }, createdAt: at },
  { id: 'b2', roundId: 'r1', type: 'page', text: '周末去哪儿', pageId: 'p1', createdAt: at },
  { id: 'b4', roundId: 'r1', type: 'deliverable', text: '说明.md', deliverableId: 'd3', deliverable: { id: 'd3', name: '说明.md', path: '', size: 10, mime: 'text/markdown' }, createdAt: at },
  { id: 'b3', roundId: 'r1', type: 'deliverable', text: '图.png', deliverableId: 'd2', deliverable: { id: 'd2', name: '图.png', path: '', size: 10, mime: 'image/png' }, createdAt: at },
]

function stub(input: RequestInfo | URL): Promise<Response> {
  const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
  if (url.includes('/api/deliverables/id/d3/')) return Promise.resolve(new Response('看[设置](/settings)里的开关', { status: 200, headers: { 'content-type': 'text/markdown' } }))
  if (url.includes('/api/tasks') && url.includes('/history?limit')) {
    return Promise.resolve(json({ liveFrom: 0, lastSeq: 0, nextBefore: null, rounds: [{ round: { id: 'r1', status: 'done', startedAt: at, finishedAt: at, summary: { tools: 0, durationMs: 1, ok: true }, refTaskId: null, sentToMain: false }, user: { text: '做个周报', attachments: [], createdAt: at }, bubbles: BUBBLES }] }))
  }
  if (url.endsWith('/api/agent')) return Promise.resolve(json({ agent: { mainChatId: MAIN, name: '三花', state: 'idle', pet: { id: 'p1', name: '三花', portrait: '/p.png', portraitSmall: '/p.png' }, activePetId: 'p1', unread: 0 }, chats: [], tasks: [] }))
  if (url.includes('/api/tasks/') && url.includes('/events?')) {
    const body = new ReadableStream<Uint8Array>({ start: (controller) => controller.enqueue(new TextEncoder().encode(': ready\n\n')) })
    return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
  }
  if (/\/api\/tasks\/main-1(\?|$)/.test(url)) return Promise.resolve(json({ task: { id: MAIN, status: 'done', createdAt: at, updatedAt: at, finishedAt: at }, canEdit: true, messages: [], liveFrom: 0, lastSeq: 0 }))
  if (url.endsWith('/api/agent/activity')) return Promise.resolve(json({ roundId: null, state: 'idle', steps: [], tasks: [], batch: null, quota: null, updatedAt: at }))
  if (url.endsWith('/api/mint/pets')) return Promise.resolve(json({ pets: [{ id: 'p1', name: '三花', portrait: '/p.png', clips: [] }] }))
  if (url.endsWith('/api/notifications?limit=50')) return Promise.resolve(json({ unread: 0, notifications: [] }))
  if (url.includes('/api/memories')) return Promise.resolve(json({ enabled: true, memories: [] }))
  if (url.endsWith('/api/tasks') || url.includes('/api/tasks?')) return Promise.resolve(json({ tasks: [] }))
  if (url.endsWith('/api/projects')) return Promise.resolve(json({ projects: [] }))
  if (url.endsWith('/api/contacts')) return Promise.resolve(json({ contacts: [], requests: [], groups: [] }))
  if (url.endsWith('/api/dms')) return Promise.resolve(json({ dms: [] }))
  if (url.includes('/api/groups')) return Promise.resolve(json({ groups: [] }))
  if (url.endsWith('/api/auth/me?optional=1')) return Promise.resolve(json({ user: { id: 'u1', username: 'u1', role: 'member', displayName: 'u1' } }))
  if (url.endsWith('/healthz')) return Promise.resolve(json({ draining: false }))
  return Promise.resolve(json({}))
}

beforeEach(() => {
  setCacheOwner('u1')
  vi.stubGlobal('fetch', vi.fn(stub))
  window.matchMedia = ((query: string) => ({ matches: query.includes('max-width: 767px'), media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver
  globalThis.IntersectionObserver = class {
    root = null
    rootMargin = ''
    thresholds = []
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
    takeRecords(): [] { return [] }
  } as unknown as typeof IntersectionObserver
  Element.prototype.scrollTo = () => undefined
  URL.createObjectURL = () => 'blob:preview'
  URL.revokeObjectURL = () => undefined
})
afterEach(() => {
  dropKept()
  cleanup()
  vi.unstubAllGlobals()
})

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>
}
const where = (): string => screen.getByTestId('where').textContent ?? ''

function openApp(start: string) {
  window.history.replaceState(null, '', start)
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ThemeProvider>
        <TooltipProvider>
          <BrowserRouter>
            <Routes>
              <Route path="/messages" element={<Link to="/">去主对话</Link>} />
              <Route path="/" element={<AgentPage />} />
              <Route path="/settings" element={<span>设置页</span>} />
              <Route path="/pages/:id/compare" element={<BackButton />} />
              <Route path="/pages/:id" element={<span>网页详情</span>} />
            </Routes>
            <Where />
          </BrowserRouter>
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

/** What a phone user has: the 消息 tab first, then the tab bar's link to the main talk. */
async function mainTalkFromMessages() {
  openApp('/messages')
  fireEvent.click(screen.getByRole('link', { name: '去主对话' }))
  await waitFor(() => expect(where()).toBe('/'))
}

/** What covers the screen on a phone; the talk itself is not a dialog. */
const cover = (): HTMLElement | null => screen.queryByRole('dialog')
const topBack = (): HTMLElement => backButtons().at(-1)!
const leave = (how: string): void => {
  if (how === '左上角返回') fireEvent.click(topBack())
  else act(() => window.history.back())
}
const docCard = () => waitFor(() => {
  const found = document.querySelector<HTMLElement>('[data-kind="deliverable"]')
  if (!found) throw new Error('no document card yet')
  return found
})

describe('a full-screen view opened from the main talk', () => {
  it.each(['左上角返回', '浏览器返回'])('closes a document preview and stays in the talk (%s)', async (how) => {
    await mainTalkFromMessages()
    fireEvent.click(await docCard())
    await waitFor(() => expect(cover()).not.toBeNull())
    leave(how)
    await waitFor(() => expect(cover()).toBeNull())
    expect(where()).toBe('/')
  })

  it.each(['左上角返回', '浏览器返回'])('closes a web page preview and stays in the talk (%s)', async (how) => {
    await mainTalkFromMessages()
    const card = await screen.findByText('周报', { selector: 'span' })
    fireEvent.click(card.closest('button')!)
    await waitFor(() => expect(cover()).not.toBeNull())
    leave(how)
    await waitFor(() => expect(cover()).toBeNull())
    expect(where()).toBe('/')
  })

  it.each(['左上角返回', '浏览器返回'])('closes the picture viewer and stays in the talk (%s)', async (how) => {
    await mainTalkFromMessages()
    const picture = await screen.findByAltText('图.png')
    fireEvent.click(picture.closest('button')!)
    await waitFor(() => expect(cover()).not.toBeNull())
    leave(how)
    await waitFor(() => expect(cover()).toBeNull())
    expect(where()).toBe('/')
  })

  it('still lets the browser back leave the talk once the preview is closed', async () => {
    await mainTalkFromMessages()
    fireEvent.click(await docCard())
    await waitFor(() => expect(cover()).not.toBeNull())
    fireEvent.click(topBack())
    await waitFor(() => expect(cover()).toBeNull())
    act(() => window.history.back())
    await waitFor(() => expect(where()).toBe('/messages'))
  })

  it('takes one back step from a page that a link inside the preview opened', async () => {
    await mainTalkFromMessages()
    const cards = await waitFor(() => {
      const found = document.querySelectorAll<HTMLElement>('[data-kind="deliverable"]')
      if (found.length < 2) throw new Error('no cards yet')
      return found
    })
    fireEvent.click(cards[1]!)
    fireEvent.click(await screen.findByRole('link', { name: '设置' }, { timeout: 8000 }))
    await waitFor(() => expect(where()).toBe('/settings'))
    act(() => window.history.back())
    await waitFor(() => expect(where()).toBe('/'))
    await new Promise((done) => setTimeout(done, 50))
    expect(cover()).toBeNull()
    act(() => window.history.back())
    await waitFor(() => expect(where()).toBe('/messages'))
  })

  it.each(['左上角返回', '浏览器返回'])('comes back to a talk opened by its own address from a page the preview moved on to (%s)', async (how) => {
    openApp('/')
    const card = await screen.findByText('周报', { selector: 'span' })
    fireEvent.click(card.closest('button')!)
    await waitFor(() => expect(cover()).not.toBeNull())
    fireEvent.keyDown(within(cover()!).getByRole('button', { name: '更多' }), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitem', { name: /对比版本/ }))
    await waitFor(() => expect(where()).toBe('/pages/p1/compare'))
    leave(how)
    await waitFor(() => expect(where()).toBe('/'))
  })

  it('takes one back step from the next preview, not two, after another one was closed', async () => {
    await mainTalkFromMessages()
    const card = await docCard()
    fireEvent.click(card)
    await waitFor(() => expect(cover()).not.toBeNull())
    act(() => window.history.back())
    await waitFor(() => expect(cover()).toBeNull())
    fireEvent.click(card)
    await waitFor(() => expect(cover()).not.toBeNull())
    act(() => window.history.back())
    await waitFor(() => expect(cover()).toBeNull())
    expect(where()).toBe('/')
  })
})

describe('a picture sent in a private chat', () => {
  it.each(['Esc 键', '浏览器返回'])('closes the large view and stays in the chat (%s)', async (how) => {
    window.history.replaceState(null, '', '/messages')
    render(
      <BrowserRouter>
        <Routes>
          <Route path="/messages" element={<Link to="/dm/d1">去私聊</Link>} />
          <Route path="/dm/:id" element={<AttachmentChip taskId="d1" path="uploads/照片.png" />} />
        </Routes>
        <Where />
      </BrowserRouter>,
    )
    fireEvent.click(screen.getByRole('link', { name: '去私聊' }))
    await waitFor(() => expect(where()).toBe('/dm/d1'))
    fireEvent.click(document.querySelector('button img')!.closest('button')!)
    await waitFor(() => expect(cover()).not.toBeNull())
    if (how === 'Esc 键') fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    else act(() => window.history.back())
    await waitFor(() => expect(cover()).toBeNull())
    expect(where()).toBe('/dm/d1')
  })
})

describe('deleting a web page on its own page', () => {
  function Detail() {
    const back = useBack()
    return <PagePanel pageId="p1" manage inline onClose={back} />
  }

  it('lands on the list and stays there', async () => {
    vi.stubGlobal('confirm', () => true)
    window.history.replaceState(null, '', '/pages')
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ThemeProvider>
          <TooltipProvider>
            <BrowserRouter>
              <Routes>
                <Route path="/pages" element={<Link to="/pages/p1">打开周报</Link>} />
                <Route path="/pages/:id" element={<Detail />} />
              </Routes>
              <Where />
            </BrowserRouter>
          </TooltipProvider>
        </ThemeProvider>
      </QueryClientProvider>,
    )
    fireEvent.click(screen.getByRole('link', { name: '打开周报' }))
    await waitFor(() => expect(where()).toBe('/pages/p1'))
    fireEvent.keyDown(screen.getByRole('button', { name: '更多' }), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitem', { name: /删除/ }))
    await waitFor(() => expect(where()).toBe('/pages'))
    await new Promise((done) => setTimeout(done, 50))
    expect(where()).toBe('/pages')
  })
})

describe('a file opened on a shared conversation', () => {
  const FILE = { id: 'd9', name: '图.png', path: '', size: 10, mime: 'image/png' }
  function Shared() {
    const [open, setOpen] = useState(false)
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>看文件</button>
        <DeliverablePreview deliverable={open ? FILE : null} token="t1" onClose={() => setOpen(false)} />
      </>
    )
  }

  it('closes the preview on the browser back and stays on the share', async () => {
    window.history.replaceState(null, '', '/messages')
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BrowserRouter>
          <Routes>
            <Route path="/messages" element={<Link to="/share/t1">去分享</Link>} />
            <Route path="/share/:token" element={<Shared />} />
          </Routes>
          <Where />
        </BrowserRouter>
      </QueryClientProvider>,
    )
    fireEvent.click(screen.getByRole('link', { name: '去分享' }))
    await waitFor(() => expect(where()).toBe('/share/t1'))
    fireEvent.click(screen.getByRole('button', { name: '看文件' }))
    await waitFor(() => expect(cover()).not.toBeNull())
    act(() => window.history.back())
    await waitFor(() => expect(cover()).toBeNull())
    expect(where()).toBe('/share/t1')
  })
})

describe('the computer view of a side chat on a phone', () => {
  function Side() {
    const [tab, setTab] = useState<'tasks' | 'chat' | 'computer' | 'pets'>('chat')
    return (
      <>
        <WorkspaceMobile
          tab={tab}
          onTab={setTab}
          chat={<button type="button" onClick={() => setTab('computer')}>开电脑</button>}
          computer={<div data-testid="computer" />}
        />
        <span data-testid="tab">{tab}</span>
      </>
    )
  }

  it.each(['左上角返回', '浏览器返回'])('goes back to the chat of the side chat, not out of it (%s)', async (how) => {
    window.history.replaceState(null, '', '/')
    render(
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Link to="/side/s1">去旁聊</Link>} />
          <Route path="/side/:id" element={<Side />} />
        </Routes>
        <Where />
      </BrowserRouter>,
    )
    fireEvent.click(screen.getByRole('link', { name: '去旁聊' }))
    await waitFor(() => expect(where()).toBe('/side/s1'))
    fireEvent.click(screen.getByRole('button', { name: '开电脑' }))
    await waitFor(() => expect(screen.getByTestId('tab').textContent).toBe('computer'))
    if (how === '左上角返回') fireEvent.click(topBack())
    else act(() => window.history.back())
    await waitFor(() => expect(screen.getByTestId('tab').textContent).toBe('chat'))
    expect(where()).toBe('/side/s1')
  })
})

describe('the install page after an authorisation round trip', () => {
  it('goes back to the page it was opened from', async () => {
    window.history.replaceState(null, '', '/')
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ThemeProvider>
          <TooltipProvider>
            <BrowserRouter>
              <Routes>
                <Route path="/" element={<Link to="/settings/connect/catalog/demo/install?oauth=1&next=/">去安装</Link>} />
                <Route path="/settings/connect/catalog/:id/install" element={<CatalogInstallPage />} />
              </Routes>
              <Where />
            </BrowserRouter>
          </TooltipProvider>
        </ThemeProvider>
      </QueryClientProvider>,
    )
    fireEvent.click(screen.getByRole('link', { name: '去安装' }))
    await waitFor(() => expect(where()).toBe('/settings/connect/catalog/demo/install'))
    await waitFor(() => expect(window.location.search).not.toContain('oauth'))
    fireEvent.click(await waitFor(() => {
      const back = backButtons()[0]
      if (!back) throw new Error('no back control')
      return back
    }))
    await waitFor(() => expect(where()).toBe('/'))
  })
})
