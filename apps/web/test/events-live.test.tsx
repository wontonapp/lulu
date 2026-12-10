// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { LinkStatus } from '../src/components/network-status'
import { UserEvents } from '../src/features/events/live'
import { ApiError } from '../src/lib/api'
import { getNetworkState, noteSuccess } from '../src/lib/network'
import { setCacheOwner } from '../src/lib/query-cache'

type Options = { onOpen?: () => void; onError?: (error: Error & { status?: number }, attempt: number) => void; onFrame?: (frame: { event?: string; data: string }) => unknown; onConnection?: (close: (immediate?: boolean) => void) => void; nudgeDelayMs?: number }
const streams = vi.hoisted(() => ({ last: null as Options | null }))
vi.mock('../src/lib/sse', () => ({
  streamSse: (options: Options) => {
    streams.last = options
    return new Promise(() => undefined)
  },
}))

beforeEach(() => {
  noteSuccess()
  setCacheOwner('u1')
  streams.last = null
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  setCacheOwner(null)
})

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <QueryClientProvider client={client}>
      <LinkStatus />
      <UserEvents>
        <div />
      </UserEvents>
    </QueryClientProvider>,
  )
  return view
}

it('reconnects silently when the server says it is restarting', async () => {
  vi.useFakeTimers()
  const view = mount()
  await act(async () => undefined)
  let closed = 0
  act(() => streams.last!.onConnection!(() => { closed += 1 }))
  act(() => streams.last!.onFrame!({ data: JSON.stringify({ kind: 'restart', payload: {} }) }))
  expect(closed).toBe(1)
  expect(getNetworkState().stream).toBe('live')
  await act(() => vi.advanceTimersByTimeAsync(2_100))
  expect(screen.queryByRole('status')).toBeNull()
  view.unmount()
})

it('drops the reconnecting mark on a terminal error', async () => {
  const view = mount()
  await act(async () => undefined)
  act(() => streams.last!.onError!(new ApiError('network', 0, 'lost'), 1))
  expect(getNetworkState().stream).toBe('reconnecting')
  act(() => streams.last!.onError!(new ApiError('bad_ticket', 404, 'gone'), 2))
  expect(getNetworkState().stream).toBe('live')
  view.unmount()
})


it('clears the bar and applies a later event after the stream reconnects', async () => {
  vi.useFakeTimers()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  let calls = 0
  const Agent = (): React.JSX.Element => {
    const query = useQuery({ queryKey: ['agent-overview'], queryFn: async () => ({ version: ++calls }) })
    return <span>{query.data?.version ?? 0}</span>
  }
  client.setQueryData(['agent-overview'], { version: 0 })
  const view = render(
    <QueryClientProvider client={client}>
      <LinkStatus />
      <UserEvents>
        <Agent />
      </UserEvents>
    </QueryClientProvider>,
  )
  await act(async () => undefined)
  act(() => streams.last!.onError!(new ApiError('network', 0, 'lost'), 1))
  expect(getNetworkState().stream).toBe('reconnecting')
  await act(() => vi.advanceTimersByTimeAsync(10_100))
  expect(screen.getByRole('status')).toBeTruthy()
  act(() => streams.last!.onOpen!())
  expect(getNetworkState()).toMatchObject({ status: 'online', stream: 'live' })
  await act(() => vi.advanceTimersByTimeAsync(100))
  await vi.waitFor(() => expect(calls).toBeGreaterThan(0))
  const before = calls
  act(() => streams.last!.onFrame!({ data: JSON.stringify({ kind: 'agent', payload: {} }) }))
  await act(() => vi.advanceTimersByTimeAsync(100))
  await vi.waitFor(() => expect(calls).toBeGreaterThan(before))
  await act(() => vi.advanceTimersByTimeAsync(2_100))
  expect(screen.queryByRole('status')).toBeNull()
  view.unmount()
})

it('marks the stream and clears it again on unmount', async () => {
  const view = mount()
  await act(async () => undefined)
  act(() => streams.last!.onError!(new ApiError('network', 0, 'lost'), 1))
  expect(getNetworkState().stream).toBe('reconnecting')
  view.unmount()
  expect(getNetworkState().stream).toBe('live')
})

it('reads the main talk again on its events even with no page showing it', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const fetched: string[] = []
  const read = (id: string) => (): Promise<{ id: string }> => {
    fetched.push(id)
    return Promise.resolve({ id })
  }
  client.setQueryData(['agent-overview'], { agent: { mainChatId: 'main-1' } })
  // Both rows were read once and their pages are closed now.
  await client.fetchQuery({ queryKey: ['task', 'main-1'], queryFn: read('main-1') })
  await client.fetchQuery({ queryKey: ['task', 'side-1'], queryFn: read('side-1') })
  client.setQueryDefaults(['task', 'main-1'], { queryFn: read('main-1') })
  client.setQueryDefaults(['task', 'side-1'], { queryFn: read('side-1') })
  fetched.length = 0
  const view = render(
    <QueryClientProvider client={client}>
      <LinkStatus />
      <UserEvents>
        <div />
      </UserEvents>
    </QueryClientProvider>,
  )
  await act(async () => undefined)
  act(() => {
    streams.last!.onFrame!({ data: JSON.stringify({ kind: 'task', payload: { taskId: 'main-1' } }) })
    streams.last!.onFrame!({ data: JSON.stringify({ kind: 'task', payload: { taskId: 'side-1' } }) })
  })
  await vi.waitFor(() => expect(fetched).toContain('main-1'))
  expect(fetched).not.toContain('side-1')
  expect(client.getQueryState(['task', 'side-1'])?.isInvalidated).toBe(true)
  view.unmount()
})

it('only marks a main talk row that has no way to fetch yet', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(['agent-overview'], { agent: { mainChatId: 'main-1' } })
  // Restored from disk: data, but its page has not opened in this session.
  client.setQueryData(['task', 'main-1'], { id: 'main-1' })
  const view = render(
    <QueryClientProvider client={client}>
      <LinkStatus />
      <UserEvents>
        <div />
      </UserEvents>
    </QueryClientProvider>,
  )
  await act(async () => undefined)
  act(() => streams.last!.onFrame!({ data: JSON.stringify({ kind: 'task', payload: { taskId: 'main-1' } }) }))
  await vi.waitFor(() => expect(client.getQueryState(['task', 'main-1'])?.isInvalidated).toBe(true))
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(client.getQueryState(['task', 'main-1'])).toMatchObject({ status: 'success', fetchStatus: 'idle' })
  view.unmount()
})

it('marks an in-flight overview dirty during an event burst and refetches once', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const first = Promise.withResolvers<{ version: number }>()
  const second = Promise.withResolvers<{ version: number }>()
  let calls = 0
  const Agent = (): null => {
    useQuery({
      queryKey: ['agent-overview'],
      queryFn: () => {
        calls += 1
        return calls === 1 ? first.promise : second.promise
      },
    })
    return null
  }
  const view = render(
    <QueryClientProvider client={client}>
      <UserEvents>
        <Agent />
      </UserEvents>
    </QueryClientProvider>,
  )
  await act(async () => undefined)
  act(() => {
    for (const kind of ['agent', 'dms', 'groups', 'tasks', 'contacts', 'agent', 'dms', 'groups', 'agent']) {
      streams.last!.onFrame!({ data: JSON.stringify({ kind, payload: {} }) })
    }
  })
  await act(async () => new Promise((resolve) => setTimeout(resolve, 60)))
  expect(calls).toBe(1)
  first.resolve({ version: 1 })
  await vi.waitFor(() => expect(calls).toBe(2))
  expect(client.getQueryState(['agent-overview'])?.fetchStatus).toBe('fetching')
  second.resolve({ version: 2 })
  await vi.waitFor(() => expect(client.getQueryData(['agent-overview'])).toEqual({ version: 2 }))
  expect(calls).toBe(2)
  view.unmount()
})

it('marks an in-flight prefix-key query dirty', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const first = Promise.withResolvers<{ version: number }>()
  const second = Promise.withResolvers<{ version: number }>()
  let calls = 0
  const Admin = (): null => {
    useQuery({
      queryKey: ['admin', 'overview'],
      queryFn: () => {
        calls += 1
        return calls === 1 ? first.promise : second.promise
      },
    })
    return null
  }
  const view = render(
    <QueryClientProvider client={client}>
      <UserEvents>
        <Admin />
      </UserEvents>
    </QueryClientProvider>,
  )
  await act(async () => undefined)
  act(() => streams.last!.onFrame!({ data: JSON.stringify({ kind: 'admin', payload: {} }) }))
  await act(async () => new Promise((resolve) => setTimeout(resolve, 60)))
  expect(calls).toBe(1)
  first.resolve({ version: 1 })
  await vi.waitFor(() => expect(calls).toBe(2))
  second.resolve({ version: 2 })
  await vi.waitFor(() => expect(client.getQueryData(['admin', 'overview'])).toEqual({ version: 2 }))
  view.unmount()
})

it('marks an in-flight overview dirty on resync and refetches once', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const first = Promise.withResolvers<{ version: number }>()
  const second = Promise.withResolvers<{ version: number }>()
  let calls = 0
  const Agent = (): null => {
    useQuery({
      queryKey: ['agent-overview'],
      queryFn: () => {
        calls += 1
        return calls === 1 ? first.promise : second.promise
      },
    })
    return null
  }
  const view = render(
    <QueryClientProvider client={client}>
      <UserEvents>
        <Agent />
      </UserEvents>
    </QueryClientProvider>,
  )
  await act(async () => undefined)
  act(() => streams.last!.onFrame!({ event: 'resync', data: '{"seq":1}' }))
  expect(calls).toBe(1)
  first.resolve({ version: 1 })
  await vi.waitFor(() => expect(calls).toBe(2))
  second.resolve({ version: 2 })
  await vi.waitFor(() => expect(client.getQueryData(['agent-overview'])).toEqual({ version: 2 }))
  view.unmount()
})

it('refetches face, wechat and channel rows from their hints', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  for (const queryKey of [['group-face', '2468'], ['wechat'], ['channels']]) client.setQueryData(queryKey, {})
  const view = render(
    <QueryClientProvider client={client}>
      <LinkStatus />
      <UserEvents>
        <div />
      </UserEvents>
    </QueryClientProvider>,
  )
  await act(async () => undefined)
  act(() => {
    streams.last!.onFrame!({ data: JSON.stringify({ kind: 'face', payload: { code: '2468' } }) })
    streams.last!.onFrame!({ data: JSON.stringify({ kind: 'wechat' }) })
    streams.last!.onFrame!({ data: JSON.stringify({ kind: 'channels' }) })
  })
  await vi.waitFor(() => {
    expect(client.getQueryState(['group-face', '2468'])?.isInvalidated).toBe(true)
    expect(client.getQueryState(['wechat'])?.isInvalidated).toBe(true)
    expect(client.getQueryState(['channels'])?.isInvalidated).toBe(true)
  })
  view.unmount()
})

it('refetches on every resync, including the first one', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(['groups'], { groups: [] })
  const view = render(
    <QueryClientProvider client={client}>
      <LinkStatus />
      <UserEvents>
        <div />
      </UserEvents>
    </QueryClientProvider>,
  )
  await act(async () => undefined)
  act(() => streams.last!.onOpen?.())
  act(() => streams.last!.onFrame!({ event: 'resync', data: '{"seq":1}' }))
  await vi.waitFor(() => expect(client.getQueryState(['groups'])?.isInvalidated).toBe(true))
  view.unmount()
})

it('revalidates once after reconnecting from a failure', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(['groups'], { groups: [] })
  const view = render(
    <QueryClientProvider client={client}>
      <LinkStatus />
      <UserEvents>
        <div />
      </UserEvents>
    </QueryClientProvider>,
  )
  await act(async () => undefined)
  act(() => streams.last!.onOpen?.())
  act(() => streams.last!.onError!(new ApiError('network', 0, 'lost'), 1))
  act(() => streams.last!.onOpen?.())
  await vi.waitFor(() => expect(client.getQueryState(['groups'])?.isInvalidated).toBe(true))
  view.unmount()
})

it('refetches the safety digest on a safety hint', async () => {
  vi.useFakeTimers()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  let calls = 0
  const Digest = (): React.JSX.Element => {
    const query = useQuery({ queryKey: ['safety-digest'], queryFn: async () => ({ version: ++calls }) })
    return <span>{query.data?.version ?? 0}</span>
  }
  client.setQueryData(['safety-digest'], { version: 0 })
  const view = render(
    <QueryClientProvider client={client}>
      <UserEvents><Digest /></UserEvents>
    </QueryClientProvider>,
  )
  await act(async () => undefined)
  act(() => streams.last!.onOpen!())
  act(() => streams.last!.onFrame!({ data: JSON.stringify({ kind: 'safety', payload: {} }) }))
  await act(() => vi.advanceTimersByTimeAsync(100))
  await vi.waitFor(() => expect(calls).toBeGreaterThan(0))
  view.unmount()
})
