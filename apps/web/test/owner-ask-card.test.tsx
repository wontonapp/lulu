// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

import { OwnerAskCard } from '../src/features/agents/owner-ask-card'

const api = vi.hoisted(() => vi.fn())
vi.mock('../src/lib/api', () => ({ api }))

const show = (id: string) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><OwnerAskCard requestId={id} /></MemoryRouter></QueryClientProvider>)

afterEach(() => {
  cleanup()
  api.mockReset()
})

it('shows the draft on a normal ask card', async () => {
  api.mockResolvedValue({ request: { kind: 'ask', status: 'pending', draft: '周四下午可以评审', where: '群「周五」', asker: '阿木' } })
  show('r1')
  await waitFor(() => expect(screen.getByText('周四下午可以评审')).toBeTruthy())
})

it('shows the interception reason on an ask card', async () => {
  api.mockResolvedValue({ request: { kind: 'ask', status: 'pending', draft: '周五可以', safetyReason: '替主人答应赴约', where: '好友私聊', asker: '阿木' } })
  show('r-reason')
  await waitFor(() => expect(screen.getByText('拦住原因：替主人答应赴约')).toBeTruthy())
})

it('labels a safety card with the judgement', async () => {
  api.mockResolvedValue({ request: { kind: 'safety', status: 'paused', draft: '草稿里有手机号', where: '群「周五」', asker: '阿木' } })
  show('r2')
  await waitFor(() => expect(screen.getByText('判定：草稿里有手机号')).toBeTruthy())
})

it('opens filled in the second time, without asking again first', async () => {
  api.mockResolvedValue({ request: { kind: 'ask', status: 'pending', draft: 'draft one', where: 'w', asker: 'a' } })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const first = render(<QueryClientProvider client={client}><MemoryRouter><OwnerAskCard requestId="r3" /></MemoryRouter></QueryClientProvider>)
  await waitFor(() => expect(first.container.textContent).toContain('draft one'))
  first.unmount()
  api.mockReturnValue(new Promise(() => undefined))
  const again = render(<QueryClientProvider client={client}><MemoryRouter><OwnerAskCard requestId="r3" /></MemoryRouter></QueryClientProvider>)
  expect(again.container.textContent).toContain('draft one')
})

function Where() {
  const location = useLocation()
  return <p data-testid="where">{location.pathname}</p>
}

const withSource = (source: unknown) => ({ request: { kind: 'ask', status: 'pending', draft: '周四下午可以评审', where: '群「周五」', asker: '阿木', source } })

it.each([
  [{ type: 'group', id: 'g1' }, '/group/g1'],
  [{ type: 'dm', id: 'd1', taskId: 't9' }, '/dm/t9'],
])('goes back to the conversation the ask came from (%o)', async (source, path) => {
  api.mockResolvedValue(withSource(source))
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<OwnerAskCard requestId="r4" />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  fireEvent.click(await screen.findByRole('link', { name: /原会话/ }))
  expect((await screen.findByTestId('where')).textContent).toBe(path)
})

it('offers no way back when the reader can no longer open the source', async () => {
  api.mockResolvedValue(withSource(null))
  show('r5')
  await waitFor(() => expect(screen.getByText('周四下午可以评审')).toBeTruthy())
  expect(screen.queryByRole('link', { name: /原会话/ })).toBeNull()
})
