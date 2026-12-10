// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { UserEvents } from '../src/features/events/live'
import { getNetworkState, noteSuccess, resetNetworkForTest } from '../src/lib/network'
import { setCacheOwner, useCacheVerified } from '../src/lib/query-cache'

let online = true
function body(text: string, signal?: AbortSignal): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      if (text) controller.enqueue(new TextEncoder().encode(text))
      signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')))
    },
  })
}

function mount(fetchImpl: typeof fetch) {
  vi.stubGlobal('fetch', fetchImpl)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  let version = 1
  client.setQueryData(['agent-overview'], { version })
  const Agent = () => {
    const query = useQuery({ queryKey: ['agent-overview'], queryFn: async () => ({ version: ++version }) })
    return <span>v{query.data?.version}</span>
  }
  const Gate = () => useCacheVerified() ? <UserEvents><Agent /></UserEvents> : null
  return {
    client,
    view: render(
      <QueryClientProvider client={client}>
        <Gate />
      </QueryClientProvider>,
    ),
  }
}

const eventCalls = (fetchImpl: ReturnType<typeof vi.fn>) =>
  fetchImpl.mock.calls.filter(([url]) => url === '/api/events').length

async function reconnecting() {
  await vi.waitFor(() => expect(getNetworkState().stream).toBe('reconnecting'))
}

beforeEach(() => {
  noteSuccess()
  setCacheOwner('u1')
  online = true
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  resetNetworkForTest()
  setCacheOwner(null)
})

it('aborts a silent stream offline, waits, then reconnects and refetches on online', async () => {
  let firstSignal: AbortSignal | null = null
  const fetchImpl = vi.fn()
    .mockImplementationOnce(async (_url: string, init: RequestInit) => {
      firstSignal = init.signal!
      return new Response(body('', init.signal!), { status: 200 })
    })
    .mockImplementation(async (_url: string, init: RequestInit) => new Response(body(': ok\n\n', init.signal!), { status: 200 }))
  mount(fetchImpl as unknown as typeof fetch)
  await vi.waitFor(() => expect(eventCalls(fetchImpl)).toBe(1))
  await vi.waitFor(() => expect(getNetworkState().stream).toBe('live'))
  expect(await screen.findByText('v1')).toBeTruthy()

  online = false
  act(() => { window.dispatchEvent(new Event('offline')) })
  await reconnecting()
  await vi.waitFor(() => expect((firstSignal as AbortSignal | null)?.aborted).toBe(true))
  // A socket that went dead with the network must not linger as "open".
  expect(eventCalls(fetchImpl)).toBe(1)

  online = true
  act(() => { window.dispatchEvent(new Event('online')) })
  await vi.waitFor(() => expect(eventCalls(fetchImpl)).toBe(2), { timeout: 250 })
  expect(await screen.findByText('v2')).toBeTruthy()
})

it('wakes the backoff at once when the page becomes visible', async () => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const fetchImpl = vi.fn()
    .mockRejectedValueOnce(new Error('Failed to fetch'))
    .mockImplementation(async (_url: string, init: RequestInit) => new Response(body(': ok\n\n', init.signal!), { status: 200 }))
  mount(fetchImpl as unknown as typeof fetch)
  await vi.waitFor(() => expect(eventCalls(fetchImpl)).toBe(1))
  await vi.waitFor(() => expect(getNetworkState().stream).toBe('reconnecting'))
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  await vi.waitFor(() => expect(eventCalls(fetchImpl)).toBe(2), { timeout: 250 })
  expect(await screen.findByText('v2')).toBeTruthy()
})

it('does not open a second connection for online or visible while live', async () => {
  const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => new Response(body(': ok\n\n', init.signal!), { status: 200 }))
  mount(fetchImpl as unknown as typeof fetch)
  await vi.waitFor(() => expect(getNetworkState().stream).toBe('live'))
  vi.useFakeTimers()
  act(() => { window.dispatchEvent(new Event('online')); document.dispatchEvent(new Event('visibilitychange')) })
  await act(async () => { await vi.advanceTimersByTimeAsync(100) })
  expect(eventCalls(fetchImpl)).toBe(1)
})

it('leaves a handshake in flight alone when online and visible arrive together', async () => {
  let signal: AbortSignal | null = null
  const flight = Promise.withResolvers<void>()
  const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
    if (_url === '/api/events') signal = init.signal!
    await flight.promise
    return new Response(body(': ok\n\n', init.signal!), { status: 200 })
  })
  mount(fetchImpl as unknown as typeof fetch)
  await vi.waitFor(() => expect(eventCalls(fetchImpl)).toBe(1))
  act(() => { window.dispatchEvent(new Event('online')); document.dispatchEvent(new Event('visibilitychange')) })
  await act(async () => undefined)
  expect((signal as AbortSignal | null)?.aborted).toBe(false)
  flight.resolve()
  await vi.waitFor(() => expect(getNetworkState().stream).toBe('live'))
  expect((signal as AbortSignal | null)?.aborted).toBe(false)
  expect(eventCalls(fetchImpl)).toBe(1)
})

it('waits while offline without spending retries, then connects on online', async () => {
  const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => new Response(body(': ok\n\n', init.signal!), { status: 200 }))
  mount(fetchImpl as unknown as typeof fetch)
  await vi.waitFor(() => expect(getNetworkState().stream).toBe('live'))
  online = false
  act(() => { window.dispatchEvent(new Event('offline')) })
  await reconnecting()
  vi.useFakeTimers()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(eventCalls(fetchImpl)).toBe(1)
  online = true
  act(() => { window.dispatchEvent(new Event('online')) })
  await act(async () => { await vi.advanceTimersByTimeAsync(100) })
  expect(eventCalls(fetchImpl)).toBe(2)
})

it.each([
  ['HTTP 404', async () => new Response('{}', { status: 404 })],
  ['evicted', async (_url: string, init: RequestInit) => new Response(body('event: evicted\ndata: {}\n\n', init.signal!), { status: 200 })],
])('keeps a terminal stream stopped after %s', async (_name, terminal) => {
  const fetchImpl = vi.fn()
    .mockRejectedValueOnce(new Error('Failed to fetch'))
    .mockImplementation(terminal as typeof fetch)
  mount(fetchImpl as unknown as typeof fetch)
  await reconnecting()
  // The retry hits the terminal answer; the bar clears and stays cleared.
  await vi.waitFor(() => expect(getNetworkState().stream).toBe('live'), { timeout: 3000 })
  expect(eventCalls(fetchImpl)).toBe(2)
  act(() => { window.dispatchEvent(new Event('offline')); window.dispatchEvent(new Event('online')); document.dispatchEvent(new Event('visibilitychange')) })
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(getNetworkState().stream).toBe('live')
  expect(eventCalls(fetchImpl)).toBe(2)
})
