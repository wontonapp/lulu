// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'

import { useLogin, useLogout } from '../src/features/auth/session'

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
)

afterEach(() => {
  onlineManager.setOnline(true)
  vi.unstubAllGlobals()
})

it('logs in and out even while queries are offline', async () => {
  // Login is the one path that must work before anything verified the session.
  onlineManager.setOnline(false)
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
    if (url.includes('/api/auth/login')) return new Response(JSON.stringify({ user: { id: 'u1', username: 'u1', role: 'member' } }), { status: 200, headers: { 'content-type': 'application/json' } })
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetch)
  const { result } = renderHook(() => useLogin(), { wrapper })
  result.current.mutate({ username: 'u1', password: 'password-123' })
  await waitFor(() => expect(result.current.isSuccess).toBe(true))
  expect(fetch.mock.calls.some(([url]) => String(url).includes('/api/auth/login'))).toBe(true)

  const { result: out } = renderHook(() => useLogout(), { wrapper })
  out.current.mutate()
  await waitFor(() => expect(out.current.isSuccess || out.current.isError).toBe(true))
  expect(fetch.mock.calls.some(([url]) => String(url).includes('/api/auth/logout'))).toBe(true)
})
