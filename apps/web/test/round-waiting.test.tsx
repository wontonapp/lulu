// @vitest-environment jsdom
import { cleanup, render as baseRender, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

import { RoundBlock } from '../src/features/agents/round'

afterEach(cleanup)

const render = (node: React.ReactNode) => baseRender(<MemoryRouter>{node}</MemoryRouter>)

const round = (category: string | null = null) => ({ id: 'r1', at: new Date().toISOString(), finishedAt: null, status: 'running' as const, category, process: null, bubbles: [], tasks: [], user: null })

it('announces waiting until the first bubble arrives', () => {
  const { container, rerender } = render(<RoundBlock round={round()} live taskId="t1" />)
  expect(screen.getByRole('status')).toBeTruthy()
  rerender(<RoundBlock round={{ ...round(), bubbles: [{ kind: 'text', text: '到了' }] }} live taskId="t1" />)
  expect(screen.queryByRole('status')).toBeNull()
  expect(container.querySelector('section')).toBeTruthy()
})

it.each(['step_limit', 'transport_unavailable', 'upstream_error', 'stopped_by_user', 'something_new'])('offers continue for %s', (category) => {
  render(<RoundBlock round={{ ...round(category), status: 'failed' }} live={false} onRetry={vi.fn()} taskId="t1" />)
  expect(document.querySelector('[data-track="round.retry"]')).toBeTruthy()
})

it.each(['invalid_input', 'permission_denied', 'connector_missing', 'context_overflow', 'quota_exceeded'])('hides continue for %s', (category) => {
  render(<RoundBlock round={{ ...round(category), status: 'failed' }} live={false} onRetry={vi.fn()} taskId="t1" />)
  expect(document.querySelector('[data-track="round.retry"]')).toBeNull()
})
