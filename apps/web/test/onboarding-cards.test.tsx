// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

const guide = {
  needed: false,
  quiet: '22:00-08:00',
  items: [
    { key: 'platforms', state: 'open' as const },
    { key: 'quiet', state: 'open' as const },
  ],
  platforms: [
    { id: 'wechat', title: '微信', linked: false },
    { id: 'feishu', title: '飞书', linked: false },
    { id: 'wecom', title: '企业微信', linked: false },
  ],
}

vi.mock('../src/lib/api', () => ({ api: vi.fn(async () => guide) }))

const { PlatformsCard, QuietCard } = await import('../src/features/chat/onboarding-cards')

afterEach(cleanup)

function wrap(node: React.ReactNode): ReturnType<typeof render> {
  return render(<QueryClientProvider client={new QueryClient()}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>)
}

it('shows platforms read-only once the guide is over', async () => {
  wrap(<PlatformsCard card={{ kind: 'platforms', ids: ['wechat', 'feishu', 'wecom'] }} />)
  await screen.findByText('微信')
  expect(screen.queryAllByRole('link')).toHaveLength(0)
  expect(screen.queryAllByRole('button')).toHaveLength(0)
})

it('shows the quiet window read-only once the guide is over', async () => {
  const { container } = wrap(<QuietCard card={{ kind: 'quiet', from: '22:00', to: '08:00' }} />)
  await waitFor(() => expect(container.querySelector('[data-card="quiet"]')).not.toBeNull())
  expect(screen.queryAllByRole('textbox')).toHaveLength(0)
  expect(screen.queryAllByRole('button')).toHaveLength(0)
})
