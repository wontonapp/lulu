// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'

import type { Round } from '../src/features/agents/model'
import { RoundBlock } from '../src/features/agents/round'
import { foldAgentEvents } from '../src/features/agents/view'

afterEach(cleanup)

function round(category: string): Round {
  return {
    id: 'r1',
    status: 'failed',
    category,
    user: null,
    process: { steps: [], tools: [], durationMs: 1_000, failed: true, running: false },
    bubbles: [],
    tasks: [],
  }
}

describe('a failed round', () => {
  it('shows running out of steps neutrally, and other failures in red', () => {
    const view = render(
      <MemoryRouter>
        <RoundBlock round={round('step_limit')} live={false} />
      </MemoryRouter>,
    )
    const line = view.container.querySelector('.process-line')!
    expect(line.getAttribute('data-tone')).toBe('neutral')
    expect(line.querySelector('.text-destructive')).toBeNull()

    view.rerender(
      <MemoryRouter>
        <RoundBlock round={round('upstream_error')} live={false} />
      </MemoryRouter>,
    )
    const red = view.container.querySelector('.process-line')!
    expect(red.getAttribute('data-tone')).toBe('danger')
    expect(red.querySelector('.text-destructive')).toBeTruthy()
  })

  it('keeps the retry button for a step-limit stop', () => {
    const view = render(
      <MemoryRouter>
        <RoundBlock round={round('step_limit')} live={false} onRetry={() => undefined} />
      </MemoryRouter>,
    )
    expect(view.container.querySelector('[data-track="round.retry"]')).toBeTruthy()
  })

  it('links to the quota setting and keeps the code behind details', () => {
    const quota = round('quota_exceeded')
    quota.process!.steps = [{ key: 'failure', text: '到了上限\nquota_exceeded · 2026-12-08T00:00:00.000Z', tone: 'fail' }]
    const view = render(
      <MemoryRouter>
        <RoundBlock round={quota} live={false} />
      </MemoryRouter>,
    )
    expect(view.container.querySelector('a[href="/settings/quota"]')).toBeTruthy()
    expect(view.container.querySelector('.process-line')!.getAttribute('data-tone')).toBe('limit')
    expect(view.container.textContent).not.toContain('quota_exceeded')
    fireEvent.click(view.container.querySelector('button[aria-expanded]')!)
    expect(view.container.textContent).toContain('quota_exceeded')
  })
})

describe('the live fold', () => {
  it('drops the read receipt when the round fails without a reply', () => {
    const view = foldAgentEvents([
      { seq: 1, ts: '2026-12-07T08:00:00.000Z', kind: 'round.started', payload: { taskId: 't1', roundId: 'r1' } },
      { seq: 2, ts: '2026-12-07T08:00:00.001Z', kind: 'message.user', payload: { taskId: 't1', roundId: 'r1', messageId: 'm1', text: '跑' } },
      { seq: 3, ts: '2026-12-07T08:00:00.002Z', kind: 'message.seen', payload: { messageId: 'm1', agentId: 'a1' } },
      { seq: 4, ts: '2026-12-07T08:00:00.003Z', kind: 'round.finished', payload: { taskId: 't1', roundId: 'r1', status: 'failed', tools: 0, durationMs: 3, ok: false, error: '到了上限', category: 'quota_exceeded' } },
    ])
    expect(view.seen).toBeNull()
    expect(view.rounds[0]!.status).toBe('failed')
    expect(view.rounds[0]!.process!.steps.some((one) => one.key === 'failure')).toBe(true)
  })
})
