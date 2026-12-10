// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const stream = { version: 0, events: [] as { kind: string; payload: { pageId?: string } }[] }
const page = {
  data: {
    id: 'p1',
    title: '周报',
    taskId: 't1',
    version: 8,
    createdAt: 0,
    updatedAt: 0,
    kind: 'page',
    versionCount: 9,
    shareToken: null,
    versions: [
      { version: 9, createdAt: 0 },
      { version: 8, createdAt: 0 },
    ],
    capabilities: { db: false, user: false, sample: false, artifact: true, assets: false, downloads: false, permissions: false, comments: false, network: false, networkOrigins: [] },
    viewer: { id: 'u1', level: 'owner', isOwner: true, canEdit: true },
    grants: [],
  },
  refetch: vi.fn(async () => ({})),
}
const preview = vi.fn(async () => 'http://preview.local/p/x')

vi.mock('../src/features/pages/data', () => ({
  usePage: () => page,
  usePageActions: () => ({
    preview: { mutateAsync: preview, isPending: false },
    rename: { mutate: vi.fn(), isPending: false },
    remove: { mutate: vi.fn(), isPending: false },
    restore: { mutate: vi.fn(), isPending: false },
    share: { mutate: vi.fn(), isPending: false },
    revoke: { mutate: vi.fn(), isPending: false },
  }),
  useGrants: () => ({ data: [] }),
  usePageDiff: () => ({ isPending: false, isError: false, data: { files: [] } }),
  useGrantActions: () => ({ grant: { mutateAsync: vi.fn(), isPending: false }, revoke: { mutateAsync: vi.fn(), isPending: false } }),
}))
vi.mock('../src/hooks/use-task-stream', () => ({ useTaskStream: () => stream }))
vi.mock('../src/features/auth/session', () => ({ useMe: () => ({ data: { id: 'u1', username: 'u1', role: 'member' } }) }))
vi.mock('../src/lib/preview', () => ({ previewSrc: (url: string) => url, usePreviewOrigin: () => 'http://preview.local' }))

beforeEach(() => {
  stream.version = 0
  stream.events = []
  page.refetch.mockClear()
  page.data.version = 8
  vi.stubGlobal('EventSource', class {
    addEventListener = () => undefined
    close = () => undefined
    onerror = null
  })
  window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
})
afterEach(cleanup)

const { PagePanel } = await import('../src/features/pages/page-panel')

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <PagePanel pageId="p1" manage inline onClose={() => undefined} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return view
}

describe('the page detail header', () => {
  it('keeps rename out of the header until asked', async () => {
    mount()
    await screen.findByText('周报')
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByLabelText('更多')).toBeTruthy()
  })

  it('follows a publish event with the new version', async () => {
    const view = mount()
    await waitFor(() => expect(screen.getByRole('combobox').textContent).toContain('8'))

    page.data.version = 9
    stream.events = [{ kind: 'preview.ready', payload: { pageId: 'p1' } }]
    stream.version = 1
    view.rerender(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <PagePanel pageId="p1" manage inline onClose={() => undefined} />
        </MemoryRouter>
      </QueryClientProvider>,
    )

    await waitFor(() => expect(page.refetch).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByRole('combobox').textContent).toContain('9'))
  })
})
