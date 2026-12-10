// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router'

import { OrderPage } from '../src/features/pets/order-page'
import type { Order } from '../src/features/pets/types'

const state = vi.hoisted(() => ({ order: null as Order | null }))
vi.mock('../src/features/pets/data', () => {
  const mutation = () => ({ mutate: vi.fn(), isPending: false })
  return {
  useOrder: () => ({ data: state.order, isPending: false, isError: false, refetch: vi.fn() }),
  useOrderEvents: () => 'live',
  useStartDraft: mutation,
  useConfirmOrder: mutation,
  useAbandonOrder: mutation,
  useContinueDraft: mutation,
  useRecheckDraft: mutation,
  useUpdateSignature: mutation,
  }
})
vi.mock('sonner', () => ({ toast: vi.fn() }))

function order(overrides: Partial<Order> = {}): Order {
  return {
    id: 'o1',
    kind: 'character',
    request: { name: '新角色', description: '一只猫', signature: { name: '歪头', durationSec: 4, motion: 'The character tilts its head.' } },
    basePetId: null,
    heldCredits: 20,
    boundHeld: 20,
    attempts: 1,
    status: 'review',
    viewer: 'owner',
    estimateSeconds: null,
    summary: '一只猫；专属动作：歪头（4 秒）',
    definitionId: null,
    deadlineAt: new Date(Date.now() + 60_000).toISOString(),
    createdAt: new Date().toISOString(),
    jobs: [],
    generation: null,
    drafts: [{ id: 'd1', files: [], check: { ok: true, issues: [] }, similarTo: [], similar: [], createdAt: new Date().toISOString() }],
    ...overrides,
  }
}

beforeEach(() => { state.order = order() })
afterEach(() => { cleanup(); state.order = null })

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <MemoryRouter initialEntries={['/pets/mint/o1']}>
      <QueryClientProvider client={client}>
        <Routes><Route path="/pets/mint/:orderId" element={<OrderPage />} /></Routes>
      </QueryClientProvider>
    </MemoryRouter>,
  )
}

it('only offers the edit button while an owner order is under review', () => {
  state.order = order({ status: 'drafting' })
  const view = renderPage()
  expect(screen.queryByRole('button', { name: '改' })).toBeNull()
  view.unmount()
  state.order = order({ status: 'minted' })
  renderPage()
  expect(screen.queryByRole('button', { name: '改' })).toBeNull()
  cleanup()
  state.order = order({ viewer: 'admin' })
  renderPage()
  expect(screen.queryByRole('button', { name: '改' })).toBeNull()
  cleanup()
  state.order = order()
  renderPage()
  expect(screen.getByRole('button', { name: '改' })).toBeTruthy()
})

it('closes the confirmation before editing and brings it back with the name', () => {
  renderPage()
  fireEvent.click(screen.getByRole('radio', { name: '选草稿 1' }))
  fireEvent.click(screen.getByRole('button', { name: /用选中的草稿确认设计/ }))
  expect(screen.getByRole('heading', { name: '确认用这版草稿正式设计？' })).toBeTruthy()
  fireEvent.change(screen.getByLabelText('名字'), { target: { value: '小草帽' } })
  fireEvent.click(screen.getByRole('button', { name: '改' }))
  expect(screen.getByRole('heading', { name: '改专属动作' })).toBeTruthy()
  expect(screen.queryByRole('heading', { name: '确认用这版草稿正式设计？' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  expect(screen.getByRole('heading', { name: '确认用这版草稿正式设计？' })).toBeTruthy()
  expect((screen.getByLabelText('名字') as HTMLInputElement).value).toBe('小草帽')
})
