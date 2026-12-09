// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { OwnerAskCard } from '../src/features/agents/owner-ask-card'

const api = vi.hoisted(() => vi.fn())
vi.mock('../src/lib/api', () => ({ api }))

const show = (id: string) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><OwnerAskCard requestId={id} /></QueryClientProvider>)

afterEach(() => {
  cleanup()
  api.mockReset()
})

it('shows the draft on a normal ask card', async () => {
  api.mockResolvedValue({ request: { kind: 'ask', status: 'pending', draft: '周四下午可以评审', where: '群「周五」', asker: '阿木' } })
  show('r1')
  await waitFor(() => expect(screen.getByText('周四下午可以评审')).toBeTruthy())
})

it('labels a safety card with the judgement', async () => {
  api.mockResolvedValue({ request: { kind: 'safety', status: 'paused', draft: '草稿里有手机号', where: '群「周五」', asker: '阿木' } })
  show('r2')
  await waitFor(() => expect(screen.getByText('判定：草稿里有手机号')).toBeTruthy())
})

it('opens filled in the second time, without asking again first', async () => {
  api.mockResolvedValue({ request: { kind: 'ask', status: 'pending', draft: 'draft one', where: 'w', asker: 'a' } })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const first = render(<QueryClientProvider client={client}><OwnerAskCard requestId="r3" /></QueryClientProvider>)
  await waitFor(() => expect(first.container.textContent).toContain('draft one'))
  first.unmount()
  api.mockReturnValue(new Promise(() => undefined))
  const again = render(<QueryClientProvider client={client}><OwnerAskCard requestId="r3" /></QueryClientProvider>)
  expect(again.container.textContent).toContain('draft one')
})
