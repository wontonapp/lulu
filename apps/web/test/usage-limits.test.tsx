// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { UsageLimits } from '../src/features/settings/usage-limits'
import { ThemeProvider } from '../src/lib/theme'

type Preset = { key: string; label: string; total: number; friend: number; text: string }
const capped = {
  text: '全部: 800点/天 暂停',
  tokensPerPoint: 1_000,
  defaultGroupPoints: 200,
  presets: [] as Preset[],
  usedPoints: 0,
  checks: [],
  rules: [{ scope: 'all', name: '全部', points: 800, period: 'day', action: 'pause' }],
  changes: [],
}
const empty: typeof capped = {
  ...capped,
  text: '',
  presets: [{ key: 'daily', label: '日常', total: 2_500, friend: 250, text: '全部: 2500点/天 暂停; 所有好友: 250点/天 暂停' }],
  rules: [],
}
let current: typeof capped = empty
let saved: { text?: string }[] = []

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

beforeEach(() => {
  current = empty
  saved = []
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
    if (url.endsWith('/api/agent/limits')) {
      if (init?.method === 'PUT') {
        saved.push(JSON.parse(String(init.body)) as { text?: string })
        return json({ saved: true })
      }
      return json(current)
    }
    return json({})
  }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function mount(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><ThemeProvider><UsageLimits /></ThemeProvider></QueryClientProvider>)
}

describe('total cap input', () => {
  it('saves a typed number above any preset', async () => {
    current = capped
    mount()
    const input = (await screen.findByLabelText('总上限点数')) as HTMLInputElement
    await waitFor(() => expect(input.value).toBe('800'))
    fireEvent.change(input, { target: { value: '25000' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(saved.length).toBe(1))
    expect(saved[0]?.text).toBe('全部: 25000点/天 暂停')
  })

  it('shows the points used today even with no cap', async () => {
    Object.assign(current, { checks: [], usedPoints: 42 })
    mount()
    expect(await screen.findByText('42 点数')).toBeTruthy()
  })

  it('sets a preset while no cap exists', async () => {
    mount()
    const preset = await screen.findByRole('button', { name: /^日常/ })
    expect(preset.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(preset)
    expect(preset.getAttribute('aria-pressed')).toBe('true')
    expect(saved.length).toBe(0)
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(saved.length).toBe(1))
    expect(saved[0]?.text).toContain('全部: 2500点/天')
  })
})
