// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { JSX, PropsWithChildren } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useOrderEvents } from '../src/features/pets/data'
import { setCacheOwner } from '../src/lib/query-cache'

function sse(body: string): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(body))
        controller.close()
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  )
}

function wrap(client: QueryClient) {
  return function Wrapper({ children }: PropsWithChildren): JSX.Element {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
}

let client: QueryClient
beforeEach(() => {
  setCacheOwner('u1')
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
})
afterEach(() => {
  vi.unstubAllGlobals()
  client.clear()
})

describe('order events', () => {
  it('stays off for a finished order', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const { result } = renderHook(() => useOrderEvents('o1', false), { wrapper: wrap(client) })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(result.current).toBe('down')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('stops the stream once the order is minted', async () => {
    const fetchMock = vi.fn(async () => sse('id: 1\ndata: {"type":"order","order":{"id":"o1","status":"minted"}}\n\n'))
    vi.stubGlobal('fetch', fetchMock)
    const { result } = renderHook(() => useOrderEvents('o1'), { wrapper: wrap(client) })
    await waitFor(() => expect(result.current).toBe('live'))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(client.getQueryData(['pets', 'order', 'o1'])).toMatchObject({ status: 'minted' })
  })
})
