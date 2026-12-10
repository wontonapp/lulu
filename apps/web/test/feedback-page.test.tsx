// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'

import { ThemeProvider } from '../src/lib/theme'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { FeedbackPage } from '../src/features/feedback/feedback-page'

let uploadResult: string[] = ['uploads/shot.png']
vi.mock('../src/lib/upload-files', () => ({ enqueueUploads: async (_u: string, _t: string, _c: string, files: File[]) => (uploadResult.length > 0 ? uploadResult : files.map(() => '')) }))
vi.mock('../src/features/auth/session', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/features/auth/session')>()), useMe: () => ({ data: { id: 'u1', username: 'alice', displayName: 'Alice', role: 'member' } }), useCacheVerified: () => true }))
vi.mock('../src/features/agents/data', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/features/agents/data')>()), useAgent: () => ({ data: { name: '噜噜', mainChatId: 'm1' } }), useAgentRest: () => undefined }))

const posts: { url: string; body: { page?: string; text?: string; images?: string[] } }[] = []

beforeEach(() => {
  posts.splice(0)
  uploadResult = ['uploads/shot.png']
  window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
    const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    if (url.includes('/api/feedback') && init?.method === 'POST') {
      posts.push({ url, body: JSON.parse(String(init.body)) as { page?: string } })
      return json({ feedback: { id: 'f1' } })
    }
    if (url.includes('/api/auth/me')) return json({ user: { id: 'u1', username: 'alice', displayName: 'Alice', role: 'member' } })
    if (url.includes('/api/agent')) return json({ agent: { name: '噜噜', mainChatId: 'm1' } })
    return json({})
  }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('feedback page', () => {
  it('carries the source page and returns after submitting', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <ThemeProvider>
        <TooltipProvider>
        <MemoryRouter initialEntries={[{ pathname: '/feedback', state: { from: '/t/abc?x=1' } }]}>
          <Routes>
            <Route path="/feedback" element={<FeedbackPage />} />
            <Route path="/t/abc" element={<p>来时的页面</p>} />
          </Routes>
        </MemoryRouter>
        </TooltipProvider>
        </ThemeProvider>
      </QueryClientProvider>,
    )
    const box = await screen.findByPlaceholderText('想反馈什么？')
    fireEvent.change(box, { target: { value: '这里点不动' } })
    await waitFor(() => expect((screen.getByRole('button', { name: '提交' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: '提交' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]!.body).toMatchObject({ text: '这里点不动', page: '/t/abc?x=1', images: [] })
    expect(await screen.findByText('来时的页面')).toBeTruthy()
  })

  it('keeps the page empty when opened directly', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <ThemeProvider>
        <TooltipProvider>
        <MemoryRouter initialEntries={['/feedback']}>
          <Routes><Route path="/feedback" element={<FeedbackPage />} /></Routes>
        </MemoryRouter>
        </TooltipProvider>
        </ThemeProvider>
      </QueryClientProvider>,
    )
    const box = await screen.findByPlaceholderText('想反馈什么？')
    fireEvent.change(box, { target: { value: '直接打开' } })
    fireEvent.click(screen.getByRole('button', { name: '提交' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]!.body.page).toBeUndefined()
  })

  it('ignores an off-site source path and falls back to me', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <ThemeProvider>
        <TooltipProvider>
        <MemoryRouter initialEntries={[{ pathname: '/feedback', state: { from: '//evil.example' } }]}>
          <Routes>
            <Route path="/feedback" element={<FeedbackPage />} />
            <Route path="/me" element={<p>我的页面</p>} />
          </Routes>
        </MemoryRouter>
        </TooltipProvider>
        </ThemeProvider>
      </QueryClientProvider>,
    )
    const box = await screen.findByPlaceholderText('想反馈什么？')
    fireEvent.change(box, { target: { value: '跳转' } })
    fireEvent.click(screen.getByRole('button', { name: '提交' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]!.body.page).toBeUndefined()
    expect(await screen.findByText('我的页面')).toBeTruthy()
  })

  it('keeps a real root source and returns to it', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <ThemeProvider>
        <TooltipProvider>
        <MemoryRouter initialEntries={[{ pathname: '/feedback', state: { from: '/' } }]}>
          <Routes>
            <Route path="/feedback" element={<FeedbackPage />} />
            <Route path="/" element={<p>首页到了</p>} />
          </Routes>
        </MemoryRouter>
        </TooltipProvider>
        </ThemeProvider>
      </QueryClientProvider>,
    )
    const box = await screen.findByPlaceholderText('想反馈什么？')
    fireEvent.change(box, { target: { value: '首页反馈' } })
    fireEvent.click(screen.getByRole('button', { name: '提交' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]!.body.page).toBe('/')
    expect(await screen.findByText('首页到了')).toBeTruthy()
  })

  it('sends uploaded image paths', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const view = render(
      <QueryClientProvider client={client}>
        <ThemeProvider>
        <TooltipProvider>
        <MemoryRouter initialEntries={['/feedback']}>
          <Routes><Route path="/feedback" element={<FeedbackPage />} /></Routes>
        </MemoryRouter>
        </TooltipProvider>
        </ThemeProvider>
      </QueryClientProvider>,
    )
    const box = await screen.findByPlaceholderText('想反馈什么？')
    fireEvent.change(box, { target: { value: '贴图' } })
    fireEvent.change(view.container.querySelector('input[type=file]') as HTMLInputElement, { target: { files: [new File(['x'], 'shot.png', { type: 'image/png' })] } })
    fireEvent.click(screen.getByRole('button', { name: '提交' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]!.body.images).toEqual(['uploads/shot.png'])
  })

  it('stays on the form and names the images that failed to upload', async () => {
    uploadResult = []
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const view = render(
      <QueryClientProvider client={client}>
        <ThemeProvider>
        <TooltipProvider>
        <MemoryRouter initialEntries={['/feedback']}>
          <Routes><Route path="/feedback" element={<FeedbackPage />} /></Routes>
        </MemoryRouter>
        </TooltipProvider>
        </ThemeProvider>
      </QueryClientProvider>,
    )
    const box = await screen.findByPlaceholderText('想反馈什么？')
    fireEvent.change(box, { target: { value: '带图' } })
    const input = view.container.querySelector('input[type=file]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['x'], 'shot.png', { type: 'image/png' })] } })
    fireEvent.click(screen.getByRole('button', { name: '提交' }))
    expect(await screen.findByText('图片没传上')).toBeTruthy()
    expect(posts).toHaveLength(0)
    expect(screen.getByPlaceholderText('想反馈什么？')).toBeTruthy()
  })
})
