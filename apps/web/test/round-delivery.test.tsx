// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Bubble, Round } from '../src/features/agents/model'
import { DeliveryLine, joinText, RoundBlock } from '../src/features/agents/round'
import { foldAgentEvents } from '../src/features/agents/view'
import { historyRounds } from '../src/features/agents/history'

afterEach(cleanup)

function round(bubbles: Bubble[], extra: Partial<Round> = {}): Round {
  return {
    id: 'r1',
    status: 'done',
    user: { id: 'u1', text: '问题', attachments: [], reactions: [], read: true },
    process: null,
    bubbles,
    tasks: [],
    ...extra,
  }
}

describe('channel marks and delivery state', () => {
  it('marks an outside user line and leaves a web line unmarked', () => {
    const marked = render(
      <MemoryRouter>
        <RoundBlock round={round([], { user: { id: 'u1', text: '微信来的', attachments: [], reactions: [], originChannel: 'wechat', read: true } })} live={false} />
      </MemoryRouter>,
    )
    expect(marked.container.textContent).toContain('微信')
    const plain = render(
      <MemoryRouter>
        <RoundBlock round={round([])} live={false} />
      </MemoryRouter>,
    )
    expect(plain.container.textContent).not.toContain('微信')
  })

  it('shows a failed delivery with its reason and retries the round', () => {
    const retry = vi.fn()
    const view = render(
      <MemoryRouter>
        <RoundBlock round={round([{ kind: 'text', text: '回答' }], { delivery: { status: 'failed', sent: 0, total: 1, channel: 'wechat', category: 'rejected' } })} live={false} onRetryDelivery={retry} />
      </MemoryRouter>,
    )
    fireEvent.click(view.container.querySelector('button')!)
    expect(retry).toHaveBeenCalledWith('r1')
  })

  it('shows partial sends and keeps a tool message bubble visible', () => {
    const retry = vi.fn()
    const view = render(
      <MemoryRouter>
        <RoundBlock round={round([{ kind: 'text', text: '发出去的', channel: 'wechat', delivery: { status: 'failed', sent: 1, total: 2, channel: 'wechat', category: 'rejected' } }])} live={false} onRetryDelivery={retry} />
      </MemoryRouter>,
    )
    expect(view.container.textContent).toContain('发出去的')
    fireEvent.click(view.container.querySelector('button')!)
    expect(retry).toHaveBeenCalled()
  })

  it('renders a human reason for every failure category without the raw code', () => {
    const categories = ['window_closed', 'rejected', 'limited', 'send_timeout', 'session_expired', 'context_expired', 'token_invalid', 'not_linked', 'connect_failed', 'egress_blocked', 'upstream_error', 'rate_limited', 'restart_unknown', 'credentials', 'quota', 'kicked', 'unconfigured', 'invalid_input', 'unknown_channel', 'internal_error']
    for (const category of categories) {
      const view = render(<DeliveryLine delivery={{ status: 'failed', sent: 0, total: 1, channel: 'wechat', category, code: '-2', attempts: 1 }} />)
      const line = view.container.querySelector(`[data-category="${category}"]`)!
      expect(line.getAttribute('data-status')).toBe('failed')
      const summary = line.querySelector('summary')!
      expect(summary.textContent).toContain('微信')
      expect(summary.textContent).not.toContain('-2')
      expect(summary.textContent).not.toContain(category)
      cleanup()
    }
  })

  it('keeps delivery details collapsed and shows code, time and attempts when opened', () => {
    const view = render(<DeliveryLine delivery={{ status: 'failed', sent: 0, total: 1, channel: 'wechat', category: 'limited', code: '-2', attempts: 2, lastAttemptAt: '2026-12-08T14:43:42.000Z' }} />)
    const details = view.container.querySelector('details')!
    expect(details.open).toBe(false)
    fireEvent.click(details.querySelector('summary')!)
    expect(details.open).toBe(true)
    expect(details.textContent).toContain('-2')
    expect(details.textContent).toContain('2')
  })

  it('calls uncertain sends unknown, not unsent, and hides retry even if allowed', () => {
    for (const category of ['send_timeout', 'restart_unknown', 'future_kind', '']) {
      const retry = vi.fn()
      const view = render(<DeliveryLine delivery={{ status: 'failed', sent: 0, total: 1, channel: 'wechat', ...(category ? { category } : {}), canRetry: true }} onRetry={retry} />)
      const summary = view.container.querySelector('summary')!
      expect(summary.textContent).toContain('不确定是否送到微信')
      expect(summary.textContent).not.toContain('没送到')
      expect(view.container.querySelector('button')).toBeNull()
      cleanup()
    }
  })

  it('hides retry when the server says it cannot retry', () => {
    const view = render(<DeliveryLine delivery={{ status: 'failed', sent: 0, total: 1, channel: 'wechat', category: 'rejected', canRetry: false }} onRetry={vi.fn()} />)
    expect(view.container.querySelector('button')).toBeNull()
  })

  it('shows delivery without a details arrow once it succeeded', () => {
    const view = render(<DeliveryLine delivery={{ status: 'sent', sent: 1, total: 1, channel: 'wechat' }} />)
    expect(view.container.querySelector('details')).toBeNull()
    expect(view.container.querySelector('[data-status="sent"]')).toBeTruthy()
  })

  it('updates from delivery.updated over the live fold', () => {
    const view = foldAgentEvents([
      { seq: 1, ts: '2026-12-08T00:00:00.000Z', kind: 'round.started', payload: { taskId: 't1', roundId: 'r1' } },
      { seq: 2, ts: '2026-12-08T00:00:00.001Z', kind: 'message.user', payload: { taskId: 't1', roundId: 'r1', messageId: 'm1', text: '发微信', originChannel: 'wechat' } },
      { seq: 3, ts: '2026-12-08T00:00:00.002Z', kind: 'delivery.updated', payload: { taskId: 't1', roundId: 'r1', channel: 'wechat', status: 'sending', sent: 0, total: 1, canRetry: false } },
      { seq: 4, ts: '2026-12-08T00:00:00.003Z', kind: 'delivery.updated', payload: { taskId: 't1', roundId: 'r1', channel: 'wechat', status: 'sent', sent: 1, total: 1, canRetry: false } },
    ])
    expect(view.rounds[0]!.user?.originChannel).toBe('wechat')
    expect(view.rounds[0]!.delivery).toMatchObject({ status: 'sent', channel: 'wechat' })
  })
})

it('applies a single-bubble delivery update by message id', () => {
  const first = foldAgentEvents([
    { seq: 1, ts: '2026-12-08T00:00:00.000Z', kind: 'round.started', payload: { taskId: 't1', roundId: 'r1' } },
    { seq: 2, ts: '2026-12-08T00:00:00.001Z', kind: 'message.bubble', payload: { taskId: 't1', roundId: 'r1', messageId: 'b1', type: 'text', text: '发出去的', channel: 'wechat' } },
    { seq: 3, ts: '2026-12-08T00:00:00.002Z', kind: 'delivery.updated', payload: { taskId: 't1', roundId: 'r1', messageId: 'b1', channel: 'wechat', status: 'failed', sent: 0, total: 1, canRetry: true } },
  ])
  expect(first.rounds[0]!.bubbles[0]!.delivery).toMatchObject({ status: 'failed' })
  expect(first.rounds[0]!.delivery).toBeUndefined()
})


it('keeps the user origin through historyRounds', () => {
  const rounds = historyRounds([{ round: { id: 'r1', status: 'done', startedAt: '2026-12-08T00:00:00.000Z', finishedAt: null, summary: null }, bubbles: [] }], [{ id: 'r1', role: 'user', text: '微信', createdAt: '2026-12-08T00:00:00.000Z', originChannel: 'wechat' }])
  expect(rounds[0]!.user?.originChannel).toBe('wechat')
})


it('does not merge a web bubble with an outgoing one', () => {
  const out = joinText([{ kind: 'text', text: '网页' }, { kind: 'text', text: '微信', channel: 'wechat' }])
  expect(out).toHaveLength(2)
})

it('keeps an overlay for a round that only exists in history', () => {
  const view = foldAgentEvents([
    { seq: 1, ts: '2026-12-08T00:00:00.000Z', kind: 'delivery.updated', payload: { taskId: 't1', roundId: 'old', channel: 'wechat', status: 'sent', sent: 1, total: 1, canRetry: false } },
  ])
  expect(view.rounds).toHaveLength(0)
  expect(view.deliveries.get('old')).toMatchObject({ status: 'sent' })
})

it('updates an image history bubble by its id over the fold', () => {
  const rounds = historyRounds([{ round: { id: 'r1', status: 'done', startedAt: '2026-12-08T00:00:00.000Z', finishedAt: null, summary: null }, bubbles: [{ id: 'b1', roundId: 'r1', type: 'deliverable', text: '图.png', channel: 'wechat', deliverableId: 'd1', deliverable: { id: 'd1', name: '图.png', path: '', size: 1, mime: 'image/png' }, createdAt: '2026-12-08T00:00:00.000Z' }] }], [])
  expect(rounds[0]!.bubbles[0]!.id).toBe('b1')
  const view = foldAgentEvents([
    { seq: 1, ts: '2026-12-08T00:00:01.000Z', kind: 'delivery.updated', payload: { taskId: 't1', roundId: 'r1', messageId: 'b1', channel: 'wechat', status: 'sent', sent: 1, total: 1, canRetry: false } },
  ])
  expect(view.bubbleDeliveries.get('b1')).toMatchObject({ status: 'sent' })
})
