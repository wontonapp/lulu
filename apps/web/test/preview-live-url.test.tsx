// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useLivePreviewUrl } from '../src/features/computer/preview-view'

afterEach(() => vi.unstubAllGlobals())

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

describe('expired preview links', () => {
  it('re-signs the page itself instead of publishing the task again', async () => {
    const fetch = vi.fn((input: RequestInfo | URL) => {
      expect(String(input)).toBe('/api/pages/p1/preview')
      return Promise.resolve(new Response(JSON.stringify({ url: 'http://preview.test/p/p1/index.html', expiresAt: Date.now() + 3_600_000 }), { status: 200, headers: { 'content-type': 'application/json' } }))
    })
    vi.stubGlobal('fetch', fetch)
    const preview = { url: 'http://preview.test/p/p1/index.html?old', path: '/index.html', pageId: 'p1', expiresAt: Date.now() + 1_000 }
    const { result } = renderHook(() => useLivePreviewUrl('t1', preview, 'http://preview.test'), { wrapper: mount() })
    expect(result.current.expired).toBe(true)
    await waitFor(() => expect(result.current.fresh.isSuccess).toBe(true))
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(result.current.url).toContain('/p/p1/index.html')
  })
})
