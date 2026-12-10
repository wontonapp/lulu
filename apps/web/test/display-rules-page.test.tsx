// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { DisplayRules } from '../src/features/settings/display-rules-page'
import { ThemeProvider } from '../src/lib/theme'

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
let page: () => Response

beforeEach(() => {
  page = () => json({ rules: [{ id: 'r', triggerKind: 'tool', triggerKey: 'file_read', transformId: 'tr', enabled: true, unavailableReason: null }], options: { tools: ['file_read'], skills: [], transforms: [{ id: 'tr', name: '墨镜' }] } })
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
    if (url.endsWith('/api/display-rules')) return Promise.resolve(page())
    if (url.endsWith('/api/agent')) return Promise.resolve(json({ agent: { name: '噜噜' }, tasks: [] }))
    if (url.endsWith('/api/tasks')) return Promise.resolve(json({ tasks: [] }))
    if (url.endsWith('/api/auth/me')) return Promise.resolve(json({ user: { id: 'u', username: 'u', role: 'member' } }))
    return Promise.resolve(json({}))
  }))
  window.matchMedia = ((query: string) => ({ matches: query.includes('max-width: 767px'), media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const mount = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ThemeProvider><MemoryRouter><DisplayRules /></MemoryRouter></ThemeProvider>
  </QueryClientProvider>,
)

it('shows user rules and choices in plain Chinese, with no rule page failure copy', async () => {
  mount()
  expect(await screen.findByText('读文件')).toBeTruthy()
  expect(screen.getAllByText('墨镜').length).toBeGreaterThan(0)
  expect(screen.getByText('用技能时')).toBeTruthy()
  expect(screen.queryByText('file_read')).toBeNull()
})

it('offers the transform even before any skill is installed', async () => {
  mount()
  expect(await screen.findByText('选当前噜噜的变身')).toBeTruthy()
  expect(screen.queryByText('当前噜噜还没有可播变身')).toBeNull()
})

it('shows the business error instead of an empty list', async () => {
  page = () => json({ error: { code: 'limit_exceeded', message: '最多 20 条显示规则' } }, 409)
  mount()
  await screen.findByText('重试').catch(() => undefined)
  expect(document.querySelector('[data-error-state]')).toBeTruthy()
  expect(screen.queryByText('加载中')).toBeNull()
})
