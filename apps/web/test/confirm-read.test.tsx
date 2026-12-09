// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { persister } from '../src/lib/query-cache'
import { useConfirmRead } from '../src/features/tasks/queries'
import type { TaskDetail } from '../src/lib/types'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

beforeEach(() => {
  persister.setOwner('u1', true)
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })))
})

function setup(seqs: number[]): { client: QueryClient; wrapper: ({ children }: { children: ReactNode }) => ReactNode } {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const detail = { messages: seqs.map((seq) => ({ id: `m${seq}`, role: 'assistant', text: '', seq, createdAt: '' })), unread: 2, lastSeq: 999 } as unknown as TaskDetail
  client.setQueryData(['task', 't'], detail)
  return { client, wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> }
}

it('clears unread when the visible seq reaches the newest message', async () => {
  const { client, wrapper } = setup([1, 2, 3])
  const { result } = renderHook(() => useConfirmRead('t'), { wrapper })
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  result.current(3)
  await waitFor(() => expect(client.getQueryData<TaskDetail>(['task', 't'])?.unread).toBe(0))
  expect(client.getQueryData<TaskDetail>(['task', 't'])?.readSeq).toBe(3)
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['task', 't'] })
})

it('keeps unread and refetches for a partial read', async () => {
  const { client, wrapper } = setup([1, 2, 3])
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  const { result } = renderHook(() => useConfirmRead('t'), { wrapper })
  result.current(2)
  await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['task', 't'] }))
  expect(client.getQueryData<TaskDetail>(['task', 't'])?.unread).toBe(2)
})
