// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const grant = vi.fn(async () => ({}))
const revoke = vi.fn(async () => ({}))
const grants: unknown[] = []

vi.mock('../src/features/pages/data', () => ({
  useGrants: () => ({ data: grants }),
  useGrantActions: () => ({ grant: { mutateAsync: grant, isPending: false }, revoke: { mutateAsync: revoke, isPending: false } }),
}))
vi.mock('../src/lib/preview', () => ({ previewSrc: (url: string) => url, usePreviewOrigin: () => 'http://preview.local' }))

const { PageShell } = await import('../src/features/pages/page-shell')

const capabilities = { db: false, user: true, userScopes: [] as ('profile' | 'email')[], sample: true, artifact: false, artifactPublish: false, assets: false, assetsUpload: 'admin' as const, downloads: false, permissions: true, comments: false, network: true, networkOrigins: ['https://api.example.com'] }
const viewer = { id: 'u1', level: 'interact' as const, isOwner: false, canEdit: false }

beforeEach(() => {
  grants.length = 0
  grant.mockClear()
  vi.stubGlobal('EventSource', class { addEventListener = () => undefined; close = () => undefined; onerror = null })
})
afterEach(cleanup)

function tree(caps = capabilities, permissionsOpen = false, who = viewer) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return (
    <QueryClientProvider client={client}>
      <PageShell pageId="p1" version={1} url="http://preview.local/p/x" title="x" capabilities={caps} viewer={who} me={{ id: 'u1', name: 'a' }} permissionsOpen={permissionsOpen} onPermissionsOpenChange={() => undefined} onUrlStale={() => undefined} />
    </QueryClientProvider>
  )
}

function mount(permissionsOpen = false) {
  return render(tree(capabilities, permissionsOpen))
}

describe('page shell grants', () => {
  it('reads changed capabilities and viewer without rebuilding the bridge', async () => {
    const added = vi.spyOn(window, 'addEventListener')
    const view = mount()
    const listens = added.mock.calls.filter(([event]) => event === 'message').length
    const frame = view.container.querySelector('iframe')!
    const nonce = new URL(frame.src).searchParams.get('__claude')!
    const posted = vi.spyOn(frame.contentWindow!, 'postMessage')
    view.rerender(tree({ ...capabilities, db: true }, false, { ...viewer, isOwner: true, canEdit: true }))
    expect(added.mock.calls.filter(([event]) => event === 'message')).toHaveLength(listens)
    window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data: { __claude: 1, nonce, id: 'u1', op: 'use', name: 'db' } }))
    await vi.waitFor(() => expect(posted).toHaveBeenCalledWith(expect.objectContaining({ id: 'u1', ok: true }), '*'))
  })

  it('grants network from the banner without a pending dialog', async () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: '允许' }))
    expect(grant).toHaveBeenCalledWith('network')
  })

  it('grants from the permissions panel', async () => {
    mount(true)
    fireEvent.click(screen.getByRole('button', { name: '允许连外部网站' }))
    expect(grant).toHaveBeenCalledWith('network')
    fireEvent.click(screen.getByRole('button', { name: '允许用噜噜' }))
    expect(grant).toHaveBeenCalledWith('sample')
  })
})
