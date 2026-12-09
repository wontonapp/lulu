// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query'
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client'
import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'

import { useRestoringGate } from '../src/lib/query-cache'

it('blocks on the provider restore from the very first frame', () => {
  const client = new QueryClient()
  const persister = {
    persistClient: async () => undefined,
    removeClient: async () => undefined,
    restoreClient: () => new Promise<never>(() => undefined),
  }
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <PersistQueryClientProvider client={client} persistOptions={{ persister: persister as never }}>{children}</PersistQueryClientProvider>
  )
  const { result } = renderHook(() => useRestoringGate(), { wrapper })
  expect(result.current).toBe(true)
})
