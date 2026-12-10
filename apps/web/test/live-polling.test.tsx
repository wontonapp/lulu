// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, type UseQueryResult } from '@tanstack/react-query'
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { act, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useChannels } from '../src/features/connect/channel-data'
import { useWechat } from '../src/features/connect/wechat-data'
import { useFacePoll } from '../src/features/groups/data'

const live = vi.hoisted(() => ({ value: false }))
const api = vi.hoisted(() => vi.fn())

vi.mock('../src/features/events/live', () => ({ useLive: () => live.value }))
vi.mock('../src/lib/api', () => ({ api }))

function wrap() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

beforeEach(() => {
  live.value = false
  api.mockReset()
  api.mockImplementation((url: string) => {
    if (url === '/api/wechat') return Promise.resolve({ link: null, login: { id: 'l', status: 'wait', qr: '', expiresAt: Date.now() + 60_000, error: null } })
    if (url === '/api/channels') return Promise.resolve({ channels: [{ channel: 'feishu', state: 'connecting' }] })
    return Promise.resolve({ code: '2468', members: [] })
  })
})
afterEach(() => {
  cleanup()
})

describe('poll fallbacks', () => {
  it.each([
    ['wechat', () => useWechat()],
    ['channels', () => useChannels()],
    ['face', () => useFacePoll('2468')],
  ])('%s stops while the user stream is connected', async (_name, hook) => {
    live.value = true
    const view = renderHook(hook as () => UseQueryResult, { wrapper: wrap() })
    await waitFor(() => expect(api).toHaveBeenCalledTimes(1))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 3_000)) })
    expect(api).toHaveBeenCalledTimes(1)
    view.unmount()
  })

  it('wechat polls while the user stream is down', async () => {
    const view = renderHook(() => useWechat(), { wrapper: wrap() })
    await waitFor(() => expect(api).toHaveBeenCalledTimes(1))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 2_000)) })
    expect(api.mock.calls.length).toBeGreaterThan(1)
    view.unmount()
  })
})
