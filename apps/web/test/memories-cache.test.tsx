// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import type { JSX } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useMemories } from '../src/features/settings/data'

const memories = [{ id: 'm1', text: '周报每周五交', scope: 'about_me' as const, createdAt: '2026-12-01T00:00:00.000Z' }]

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

/** The home page lists memories; the settings dialog reads the same endpoint. */
function AgentSide(): JSX.Element {
  const memories = useMemories()
  return <p data-testid="agent-side">{memories.data?.memories.map((one) => one.text).join(',') ?? '读取中'}</p>
}

function SettingsSide(): JSX.Element {
  const memories = useMemories()
  return <p data-testid="settings-side">{memories.data ? memories.data.memories.length : '读取中'}</p>
}

describe('the memories cache is shared by the home page and the settings dialog', () => {
  it('keeps the settings payload shape and stays readable on both sides', async () => {
    const fetchMock = vi.fn(async () => json({ enabled: true, memories }))
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrap = (element: JSX.Element): JSX.Element => <QueryClientProvider client={client}>{element}</QueryClientProvider>

    render(wrap(<AgentSide />))
    await waitFor(() => expect(screen.getByTestId('agent-side').textContent).toBe('周报每周五交'))

    // Opening 设置 → 记忆 mounts a second observer on the same key and refetches.
    render(wrap(<SettingsSide />))
    await waitFor(() => expect(screen.getByTestId('settings-side').textContent).toBe('1'))

    expect(screen.getByTestId('agent-side').textContent).toBe('周报每周五交')
    expect(client.getQueryData(['memories'])).toMatchObject({ enabled: true, memories })
  })
})
