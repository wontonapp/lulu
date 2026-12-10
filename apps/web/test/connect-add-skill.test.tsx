// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AddConnectPage } from '../src/features/connect/install-page'
import { describeCategory } from '../src/lib/errors'
import { setCacheOwner } from '../src/lib/query-cache'
import { ThemeProvider } from '../src/lib/theme'

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }), Toaster: () => null }))

const ADDRESS = 'https://github.com/acme/made-up-skill/tree/main/skills/made-up'
const OTHER = 'https://github.com/acme/not-a-skill'
const respond = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

let previewReply: () => Response

beforeEach(() => {
  sessionStorage.clear()
  setCacheOwner('u1', true)
  vi.mocked(toast.error).mockClear()
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
    if (url.endsWith('/api/connectors/preview')) return Promise.resolve(previewReply())
    return Promise.resolve(respond(200, {}))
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

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <MemoryRouter initialEntries={['/settings/connect/add']}>
          <Routes>
            <Route path="/settings/connect/add" element={<AddConnectPage />} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

async function submit(address: string) {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: address } })
  fireEvent.click(screen.getByRole('button', { name: '下一步' }))
}

describe('adding a skill from a GitHub address', () => {
  it('shows the license the server reports and the address the user typed', async () => {
    previewReply = () => respond(200, { previewId: 'p1', name: '自造技能', runtime: '', permission: '', domains: [], tools: [], version: null, license: '非商业许可', docsUrl: '', oauth: false })
    mount()
    await submit(ADDRESS)
    expect(await screen.findByText('非商业许可')).toBeTruthy()
    const link = screen.getByRole('link', { name: ADDRESS })
    expect(link.getAttribute('href')).toBe(ADDRESS)
  })

  it('keeps the previewed address when a later preview fails', async () => {
    previewReply = () => respond(200, { previewId: 'p1', name: '自造技能', runtime: '', permission: '', domains: [], tools: [], version: null, license: '非商业许可', docsUrl: '', oauth: false })
    mount()
    await submit(ADDRESS)
    await screen.findByRole('link', { name: ADDRESS })
    previewReply = () => respond(422, { error: { code: 'connector_failed', message: 'no SKILL.md', category: 'no_skill' } })
    fireEvent.change(screen.getByDisplayValue(ADDRESS), { target: { value: OTHER } })
    fireEvent.click(screen.getByRole('button', { name: '下一步' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(screen.getByRole('link', { name: ADDRESS })).toBeTruthy()
    expect(screen.queryByRole('link', { name: OTHER })).toBeNull()
  })

  it('tells the user there is no skill there when the server says so', async () => {
    previewReply = () => respond(422, { error: { code: 'connector_failed', message: 'no SKILL.md', category: 'no_skill' } })
    mount()
    await submit(ADDRESS)
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe(describeCategory('no_skill').title)
  })
})
