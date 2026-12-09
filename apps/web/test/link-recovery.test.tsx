// @vitest-environment jsdom
import { QueryCache, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, cleanup, render, screen } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { LinkRecovery } from '../src/components/link-recovery'
import { LinkStatus } from '../src/components/network-status'
import { UserEvents } from '../src/features/events/live'
import { useMe } from '../src/features/auth/session'
import { ApiError } from '../src/lib/api'
import { clearStream, noteFailure, noteSuccess } from '../src/lib/network'
import { persister, setCacheOwner } from '../src/lib/query-cache'

type Options = { onOpen?: () => void; onFrame?: (frame: { event?: string; data: string }) => unknown }
const streams = vi.hoisted(() => ({ last: null as Options | null }))
vi.mock('../src/lib/sse', () => ({
  streamSse: (options: Options) => {
    streams.last = options
    return new Promise(() => undefined)
  },
}))

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(0)
})

afterEach(() => {
  cleanup()
  noteSuccess()
  clearStream('user')
  setCacheOwner(null)
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function Shell({ calls }: { calls: { other: number } }): React.JSX.Element {
  const me = useMe()
  const agent = useQuery({ queryKey: ['agent-overview'], queryFn: async () => (await (await fetch('/api/agent-overview')).json()) as { version: number } })
  const other = useQuery({ queryKey: ['other'], queryFn: async () => { calls.other += 1; if (calls.other === 1) throw new ApiError('internal', 500, 'other'); return 'other ok' } })
  useEffect(() => {
    if (me.data) persister.verify()
  }, [me.data])
  return (
    <>
      <LinkStatus />
      <LinkRecovery />
      <UserEvents>
        <span>{me.data?.username ?? ''}</span>
        <span>{agent.data ? 'agent ok' : ''}</span>
        <span>{other.data ?? ''}</span>
      </UserEvents>
    </>
  )
}

it('recovers auth, the live stream, a later frame and the bar after health returns', async () => {
  vi.useFakeTimers()
  const network = await import('../src/lib/network')
  network.resetNetworkForTest()
  setCacheOwner('u1', false)
  const calls = { health: 0, me: 0, agent: 0, other: 0 }
  const health = Promise.withResolvers<Response>()
  const agentGate = Promise.withResolvers<Response>()
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
    const url = String(input)
    if (url.includes('/healthz')) {
      calls.health += 1
      return health.promise
    }
    if (url.includes('/api/auth/me')) {
      if (calls.me++ === 0) return new Response('Bad Gateway', { status: 502 })
      return new Response(JSON.stringify({ user: { id: 'u1', username: 'r86' } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/api/agent-overview')) { calls.agent += 1; return agentGate.promise }
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  }))
  const client = new QueryClient({ queryCache: new QueryCache({ onError: (error) => noteFailure(error), onSuccess: () => noteSuccess() }), defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  render(
    <QueryClientProvider client={client}>
      <Shell calls={calls} />
    </QueryClientProvider>,
  )
  for (let i = 0; i < 5; i += 1) await act(() => vi.advanceTimersByTimeAsync(0))
  expect(calls.me).toBe(1)
  for (let i = 0; i < 5; i += 1) await act(() => vi.advanceTimersByTimeAsync(0))
  expect(network.getNetworkState().status).toBe('server_error')
  expect(streams.last).toBeNull()
  act(() => network.probeNow())
  await act(() => vi.advanceTimersByTimeAsync(10_100))
  await act(() => vi.advanceTimersByTimeAsync(100))
  expect(screen.getByRole('status')).toBeTruthy()
  await act(async () => { agentGate.resolve(new Response(JSON.stringify({ version: calls.agent }), { status: 200, headers: { 'content-type': 'application/json' } })); health.resolve(new Response('ok', { status: 200 })); await Promise.resolve() })
  for (let i = 0; i < 10; i += 1) await act(() => vi.advanceTimersByTimeAsync(0))
  await vi.waitFor(() => expect(screen.getByText('r86')).toBeTruthy())
  await vi.waitFor(() => expect(streams.last).not.toBeNull())
  expect(persister.verified()).toBe(true)
  await act(() => vi.advanceTimersByTimeAsync(2_100))
  expect(screen.queryByRole('status')).toBeNull()

  act(() => streams.last!.onOpen!())
  expect(screen.getByText('agent ok')).toBeTruthy()
  const before = calls.agent
  act(() => streams.last!.onFrame!({ data: JSON.stringify({ kind: 'agent', payload: {} }) }))
  await act(() => vi.advanceTimersByTimeAsync(100))
  await vi.waitFor(() => expect(calls.agent).toBeGreaterThan(before))
  expect(calls.other).toBeGreaterThan(1)

  const meBefore = calls.me
  network.noteFailure(new ApiError('api_down', 502, 'again'))
  await act(() => vi.advanceTimersByTimeAsync(1_000))
  expect(calls.me).toBe(meBefore)
  await act(() => vi.advanceTimersByTimeAsync(29_000))
  await vi.waitFor(() => expect(calls.me).toBeGreaterThan(meBefore))
})

it('does not rerun a lone 500 while health stays fine', async () => {
  vi.useFakeTimers()
  const network = await import('../src/lib/network')
  network.resetNetworkForTest()
  vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })))
  const client = new QueryClient({ queryCache: new QueryCache({ onError: (error) => noteFailure(error), onSuccess: () => noteSuccess() }), defaultOptions: { queries: { retry: false } } })
  let runs = 0
  const Broken = (): React.JSX.Element => {
    const query = useQuery({
      queryKey: ['broken'],
      queryFn: async () => {
        runs += 1
        if (runs === 1) throw new ApiError('internal', 500, 'only this')
        return 'ok'
      },
    })
    return <span>{query.data ?? ''}</span>
  }
  const view = render(
    <QueryClientProvider client={client}>
      <LinkStatus />
      <LinkRecovery />
      <Broken />
    </QueryClientProvider>,
  )
  await act(async () => undefined)
  await act(() => vi.advanceTimersByTimeAsync(1_000))
  expect(network.getNetworkState().status).toBe('online')
  await act(() => vi.advanceTimersByTimeAsync(2_100))
  expect(runs).toBe(1)
  expect(screen.queryByRole('status')).toBeNull()
  view.unmount()
})

it('does not rerun a trailing retry after unmount', async () => {
  vi.useFakeTimers()
  const network = await import('../src/lib/network')
  network.resetNetworkForTest()
  vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })))
  const client = new QueryClient({ queryCache: new QueryCache({ onError: (error) => noteFailure(error), onSuccess: () => noteSuccess() }), defaultOptions: { queries: { retry: false } } })
  let runs = 0
  const Me = (): React.JSX.Element => {
    const query = useQuery({ queryKey: ['me'], networkMode: 'always', queryFn: async () => { runs += 1; if (runs === 1) throw new ApiError('internal', 500, 'me'); return 'me' } })
    return <span>{query.data ?? ''}</span>
  }
  const view = render(
    <QueryClientProvider client={client}>
      <Me />
      <LinkRecovery />
    </QueryClientProvider>,
  )
  for (let i = 0; i < 5; i += 1) await act(() => vi.advanceTimersByTimeAsync(0))
  expect(runs).toBe(1)
  network.noteFailure(new ApiError('api_down', 502, 'first'))
  await act(() => vi.advanceTimersByTimeAsync(1_000))
  await vi.waitFor(() => expect(runs).toBe(2))
  network.noteFailure(new ApiError('api_down', 502, 'second'))
  await act(() => vi.advanceTimersByTimeAsync(1_000))
  expect(runs).toBe(2)
  view.rerender(
    <QueryClientProvider client={client}>
      <Me />
    </QueryClientProvider>,
  )
  await act(() => vi.advanceTimersByTimeAsync(31_000))
  expect(runs).toBe(2)
})

it('skips a trailing retry when the link is down again by then', async () => {
  vi.useFakeTimers()
  const network = await import('../src/lib/network')
  network.resetNetworkForTest()
  vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })))
  const client = new QueryClient({ queryCache: new QueryCache({ onError: (error) => noteFailure(error), onSuccess: () => noteSuccess() }), defaultOptions: { queries: { retry: false } } })
  let runs = 0
  const Me = (): React.JSX.Element => {
    const query = useQuery({ queryKey: ['me'], networkMode: 'always', queryFn: async () => { runs += 1; if (runs === 1) throw new ApiError('internal', 500, 'me'); return 'me' } })
    return <span>{query.data ?? ''}</span>
  }
  render(
    <QueryClientProvider client={client}>
      <LinkRecovery />
      <Me />
    </QueryClientProvider>,
  )
  for (let i = 0; i < 5; i += 1) await act(() => vi.advanceTimersByTimeAsync(0))
  expect(runs).toBe(1)
  network.noteFailure(new ApiError('api_down', 502, 'first'))
  await act(() => vi.advanceTimersByTimeAsync(1_000))
  await vi.waitFor(() => expect(runs).toBe(2))
  network.noteFailure(new ApiError('api_down', 502, 'second'))
  await act(() => vi.advanceTimersByTimeAsync(1_000))
  expect(runs).toBe(2)
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
  network.noteFailure(new ApiError('network', 0, 'down again'))
  await act(() => vi.advanceTimersByTimeAsync(31_000))
  expect(runs).toBe(2)
})

it('retries only me when the recovery was not a confirmed outage', async () => {
  vi.useFakeTimers()
  const network = await import('../src/lib/network')
  network.resetNetworkForTest()
  vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })))
  const client = new QueryClient({ queryCache: new QueryCache({ onError: (error) => noteFailure(error), onSuccess: () => noteSuccess() }), defaultOptions: { queries: { retry: false } } })
  const calls = { me: 0, other: 0 }
  const Pair = (): React.JSX.Element => {
    const me = useQuery({ queryKey: ['me'], queryFn: async () => { calls.me += 1; if (calls.me === 1) throw new ApiError('internal', 500, 'me'); return 'me' } })
    const other = useQuery({ queryKey: ['other'], queryFn: async () => { calls.other += 1; throw new ApiError('internal', 500, 'other') } })
    return <span>{me.data ?? ''}{other.data ?? ''}</span>
  }
  render(
    <QueryClientProvider client={client}>
      <LinkStatus />
      <LinkRecovery />
      <Pair />
    </QueryClientProvider>,
  )
  for (let i = 0; i < 5; i += 1) await act(() => vi.advanceTimersByTimeAsync(0))
  expect(calls).toEqual({ me: 1, other: 1 })
  await act(() => vi.advanceTimersByTimeAsync(1_000))
  await vi.waitFor(() => expect(calls.me).toBe(2))
  expect(calls.other).toBe(1)
})

it('upgrades a pending me-only retry when a confirmed outage recovers', async () => {
  vi.useFakeTimers()
  const network = await import('../src/lib/network')
  network.resetNetworkForTest()
  vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })))
  const client = new QueryClient({ queryCache: new QueryCache({ onError: (error) => noteFailure(error), onSuccess: () => noteSuccess() }), defaultOptions: { queries: { retry: false } } })
  const calls = { me: 0, other: 0 }
  let meFail = true
  let otherFail = false
  const Pair = (): React.JSX.Element => {
    const me = useQuery({ queryKey: ['me'], queryFn: async () => { calls.me += 1; if (meFail) throw new ApiError('internal', 500, 'me'); return 'me' } })
    const other = useQuery({ queryKey: ['other'], queryFn: async () => { calls.other += 1; if (calls.other === 1 || otherFail) throw new ApiError('internal', 500, 'other'); return 'other' } })
    return <span>{me.data ?? ''}{other.data ?? ''}</span>
  }
  render(
    <QueryClientProvider client={client}>
      <LinkRecovery />
      <Pair />
    </QueryClientProvider>,
  )
  for (let i = 0; i < 5; i += 1) await act(() => vi.advanceTimersByTimeAsync(0))
  expect(calls).toEqual({ me: 1, other: 1 })
  network.noteFailure(new ApiError('api_down', 502, 'warm'))
  await act(() => vi.advanceTimersByTimeAsync(1_000))
  await vi.waitFor(() => expect(calls).toEqual({ me: 2, other: 2 }))
  otherFail = true
  await act(async () => { await client.refetchQueries({ queryKey: ['other'], type: 'active' }) })
  expect(calls.other).toBe(3)
  network.noteFailure(new ApiError('internal', 500, 'plain'))
  await act(() => vi.advanceTimersByTimeAsync(1_000))
  expect(calls).toEqual({ me: 2, other: 3 })
  network.noteFailure(new ApiError('api_down', 502, 'confirmed'))
  await act(() => vi.advanceTimersByTimeAsync(1_000))
  expect(calls).toEqual({ me: 2, other: 3 })
  meFail = false
  await act(() => vi.advanceTimersByTimeAsync(30_000))
  await vi.waitFor(() => expect(calls.me).toBeGreaterThan(2))
  expect(calls.other).toBeGreaterThan(3)
})
