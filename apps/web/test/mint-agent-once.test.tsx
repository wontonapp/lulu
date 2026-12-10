// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router'

import { MobileTabs } from '../src/features/agents/shell'
import { UserEvents } from '../src/features/events/live'
import { MintPage } from '../src/features/pets/mint-page'
import { setCacheOwner } from '../src/lib/query-cache'

type Options = { onFrame?: (frame: { event?: string; data: string }) => unknown }
const streams = vi.hoisted(() => ({ last: null as Options | null }))
const openOrder = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }))
vi.mock('../src/lib/sse', () => ({
  streamSse: (options: Options) => {
    streams.last = options
    return new Promise(() => undefined)
  },
}))
vi.mock('../src/features/auth/session', () => ({ useMe: () => ({ data: { id: 'u1', role: 'member' } }) }))
vi.mock('../src/features/pets/data', () => ({
  usePets: () => ({ data: [{ id: 'p1', name: '灰猫', status: 'active', portrait: null, portraitFallback: null, transparentPortrait: false, clips: [] }] }),
  useCredits: () => ({ data: { balance: 0 } }),
  useOrders: () => ({ data: [] }),
  useOpenOrder: () => openOrder,
}))
vi.mock('../src/features/tasks/queries', () => ({ uploadStaging: vi.fn(async () => ['staging/x']) }))
vi.mock('../src/features/me/cards', () => ({ usePinnedCard: () => null }))

beforeEach(() => {
  setCacheOwner('u1')
  streams.last = null
})
afterEach(() => {
  cleanup()
  setCacheOwner(null)
  vi.unstubAllGlobals()
})

it('reads /api/agent once when the mint page opens into an event burst', async () => {
  const gate = Promise.withResolvers<Response>()
  let calls = 0
  let name = '噜噜'
  vi.stubGlobal('fetch', vi.fn(async () => {
    calls += 1
    if (calls === 1) return gate.promise
    return Response.json({ agent: { mainChatId: 'main-1', name, pet: null, chats: [], tasks: [] } })
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <MemoryRouter initialEntries={['/pets/mint']}>
      <QueryClientProvider client={client}>
        <UserEvents>
          <MobileTabs active="chat" />
          <MintPage />
        </UserEvents>
      </QueryClientProvider>
    </MemoryRouter>,
  )
  await act(async () => undefined)
  act(() => streams.last!.onFrame!({ event: 'boot', data: '{}' }))
  await act(async () => new Promise((resolve) => setTimeout(resolve, 60)))
  expect(calls).toBe(1)
  gate.resolve(Response.json({ agent: { mainChatId: 'main-1', name, pet: null, chats: [], tasks: [] } }))
  await vi.waitFor(() => expect(client.getQueryState(['agent-overview'])?.status).toBe('success'))
  expect(calls).toBe(1)
  name = '新名字'
  act(() => streams.last!.onFrame!({ data: JSON.stringify({ kind: 'agent', payload: {} }) }))
  await vi.waitFor(() => expect(calls).toBe(2))
  await vi.waitFor(() => expect((client.getQueryData(['agent-overview']) as { agent: { name: string } }).agent.name).toBe('新名字'))
  view.unmount()
})


it('sends the signature note for a character', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ agent: { mainChatId: 'main-1', name: '噜噜', pet: null, chats: [], tasks: [] } })))
  openOrder.mutate.mockClear()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <MemoryRouter initialEntries={['/pets/mint']}>
      <QueryClientProvider client={client}>
        <MintPage />
      </QueryClientProvider>
    </MemoryRouter>,
  )
  fireEvent.click(await screen.findByRole('button', { name: /新角色/ }))
  fireEvent.change(screen.getByLabelText('想要什么样的噜噜'), { target: { value: '戴草帽的小狐狸' } })
  fireEvent.change(screen.getByLabelText('专属动作'), { target: { value: '歪头眨眼' } })
  fireEvent.click(screen.getByRole('button', { name: /提交给设计师/ }))
  expect(openOrder.mutate.mock.calls[0]![0]).toMatchObject({ kind: 'character', request: { signatureNote: '歪头眨眼' } })
})

it('opens character without a signature note when left empty', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ agent: { mainChatId: 'main-1', name: '噜噜', pet: null, chats: [], tasks: [] } })))
  openOrder.mutate.mockClear()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <MemoryRouter initialEntries={['/pets/mint']}>
      <QueryClientProvider client={client}>
        <MintPage />
      </QueryClientProvider>
    </MemoryRouter>,
  )
  fireEvent.click(await screen.findByRole('button', { name: /新角色/ }))
  fireEvent.change(screen.getByLabelText('想要什么样的噜噜'), { target: { value: '戴草帽的小狐狸' } })
  fireEvent.click(screen.getByRole('button', { name: /提交给设计师/ }))
  expect(openOrder.mutate.mock.calls[0]![0].request.signatureNote).toBeUndefined()
})


it('hides the signature note on potions and leaves it off the request', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ agent: { mainChatId: 'main-1', name: '噜噜', pet: null, chats: [], tasks: [] } })))
  openOrder.mutate.mockClear()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <MemoryRouter initialEntries={['/pets/mint']}>
      <QueryClientProvider client={client}>
        <MintPage />
      </QueryClientProvider>
    </MemoryRouter>,
  )
  fireEvent.click(await screen.findByRole('button', { name: /新角色/ }))
  fireEvent.change(screen.getByLabelText('专属动作'), { target: { value: '歪头眨眼' } })
  fireEvent.click(screen.getByRole('button', { name: /^药水/ }))
  expect(screen.queryByLabelText('专属动作')).toBeNull()
  fireEvent.change(screen.getByLabelText('想要什么动作'), { target: { value: '眨一下眼' } })
  fireEvent.click(screen.getByRole('button', { name: /提交给设计师/ }))
  const sent = openOrder.mutate.mock.calls[0]![0]
  expect(sent.kind).toBe('transform')
  expect(sent.request.signatureNote).toBeUndefined()
})
