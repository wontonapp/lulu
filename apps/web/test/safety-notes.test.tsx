// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'

import { SafetyDigestBar, StatusStrip } from '../src/features/agents/safety'

it('shows live safety status and hides an expired one', () => {
  const { rerender } = render(<StatusStrip notes={[{ agentId: 'a', kind: 'safety_unavailable', text: '检查不可用', detail: null, updatedAt: 1, expiresAt: null }]} />)
  expect(screen.getByText('检查不可用')).toBeTruthy()
  rerender(<StatusStrip notes={[{ agentId: 'a', kind: 'safety_restored', text: '已解除', detail: null, updatedAt: 1, expiresAt: Date.now() - 1 }]} />)
  expect(screen.queryByText('已解除')).toBeNull()
})

afterEach(() => vi.useRealTimers())

it('drops each timed note on its own deadline', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000)
  render(<StatusStrip notes={[
    { agentId: 'a', kind: 'safety_restored', text: '先到期', detail: null, updatedAt: 1, expiresAt: 2_000 },
    { agentId: 'b', kind: 'safety_restored', text: '后到期', detail: null, updatedAt: 1, expiresAt: 3_000 },
  ]} />)
  expect(screen.getByText('先到期')).toBeTruthy()
  await act(() => vi.advanceTimersByTimeAsync(1_100))
  expect(screen.queryByText('先到期')).toBeNull()
  expect(screen.getByText('后到期')).toBeTruthy()
  await act(() => vi.advanceTimersByTimeAsync(1_000))
  expect(screen.queryByText('后到期')).toBeNull()
})

it('shows one digest row per source with its count and events', () => {
  render(<SafetyDigestBar items={[{ sourceKind: 'group', sourceId: 'g', sourceName: '安全群', count: 2, lastAt: 2, events: [{ id: 'e1', kind: 'unavailable', detail: '超时', excerpt: '原文', requesterName: '小明', at: 1 }, { id: 'e2', kind: 'restore', detail: null, excerpt: null, requesterName: null, at: 2 }] }]} />)
  expect(screen.getAllByText(/安全群/)).toHaveLength(1)
  expect(screen.getByText(/安全群/).closest('details')).not.toBeNull()
  expect(screen.getByText(/2 次/)).toBeTruthy()
  expect(screen.getByText(/超时/)).toBeTruthy()
})
