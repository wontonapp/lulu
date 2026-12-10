// @vitest-environment jsdom
import { withUpstreamTag } from '@cellar/shared'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'

import { mergedOutcome, previousTurn, type Round } from '../src/features/agents/model'
import { RoundBlock } from '../src/features/agents/round'
import { StatusPanel } from '../src/features/agents/status-panel'
import { foldAgentEvents } from '../src/features/agents/view'

afterEach(cleanup)

const RAW = withUpstreamTag("ds-depin: Invalid 'tools[0].function.name' does not match", 400, 'invalid_request_error')

function failed(id: string, category: string | null, error: string | null): Round {
  return {
    id,
    status: 'failed',
    category,
    error,
    user: null,
    process: { steps: error ? [{ key: 'failure', text: error, tone: 'fail' }] : [], tools: [], durationMs: 1_000, failed: true, running: false },
    bubbles: [],
    tasks: [],
  }
}

function card(round: Round, previous: Round | null = null) {
  return render(
    <MemoryRouter>
      <RoundBlock round={round} previous={previous} live={false} onRetry={() => undefined} />
    </MemoryRouter>,
  )
}

const retryButtons = (root: HTMLElement) => root.querySelectorAll('[data-track="round.retry"]')
const reportLinks = (root: HTMLElement) => root.querySelectorAll('a[href="/feedback"]')
const detailsToggle = (root: HTMLElement) => root.querySelector<HTMLButtonElement>('button[aria-expanded]')!

/** What the card says, without its buttons and links. */
function sentence(root: HTMLElement): string {
  const copy = root.cloneNode(true) as HTMLElement
  copy.querySelectorAll('button, a').forEach((node) => node.remove())
  return copy.textContent ?? ''
}

describe('a model failure card', () => {
  it('keeps the upstream wording and status out of the card until details are opened', () => {
    const view = card(failed('r1', 'upstream_error', RAW))
    const text = view.container.textContent ?? ''
    for (const raw of ['invalid_request_error', '400', 'ds-depin']) expect(text).not.toContain(raw)
    expect(detailsToggle(view.container).getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(detailsToggle(view.container))
    expect(view.container.textContent).toContain('invalid_request_error')
    expect(view.container.textContent).toContain('400')
  })

  it('says the same thing for the same category, with or without a category', () => {
    const a = sentence(card(failed('r1', 'upstream_error', RAW)).container)
    cleanup()
    const b = sentence(card(failed('r2', 'upstream_error', 'another upstream sentence')).container)
    cleanup()
    const c = sentence(card(failed('r3', null, 'older round without a category')).container)
    expect(a.length).toBeGreaterThan(0)
    expect(b).toBe(a)
    expect(c).toBe(a)
  })

  it('offers continue on the first rejection and sends to feedback when the same rejection repeats', () => {
    const first = failed('r1', 'upstream_error', RAW)
    expect(retryButtons(card(first).container)).toHaveLength(1)
    cleanup()
    const repeat = card(failed('r2', 'upstream_error', RAW), first)
    expect(retryButtons(repeat.container)).toHaveLength(0)
    expect(reportLinks(repeat.container)).toHaveLength(1)
  })

  it('keeps continue when the earlier failure was another reason, another 400, or a good round', () => {
    const other = failed('r1', 'upstream_error', withUpstreamTag('HTTP unauthorized', 401, 'invalid_api_key'))
    expect(retryButtons(card(failed('r2', 'upstream_error', RAW), other).container)).toHaveLength(1)
    cleanup()
    const otherBadRequest = failed('r1', 'upstream_error', withUpstreamTag('image is too large', 400, 'invalid_request_error'))
    expect(retryButtons(card(failed('r2', 'upstream_error', RAW), otherBadRequest).container)).toHaveLength(1)
    cleanup()
    const earlierOk: Round = { ...failed('r0', null, null), status: 'done' }
    expect(retryButtons(card(failed('r2', 'upstream_error', RAW), earlierOk).container)).toHaveLength(1)
  })

  it.each([
    ['500', withUpstreamTag('server error', 500, 'server_error')],
    ['502', withUpstreamTag('bad gateway', 502)],
    ['503', withUpstreamTag('unavailable', 503)],
    ['408', withUpstreamTag('request timeout', 408)],
    ['429', withUpstreamTag('rate limited', 429, 'rate_limit_exceeded')],
    ['499', withUpstreamTag('client closed', 499)],
    ['a timeout with no tag', 'model took too long to answer'],
    ['an old round without the tag', "Invalid 'tools[0]' invalid_request_error HTTP 400"],
  ])('keeps continue when %s repeats', (_name, error) => {
    const first = failed('r1', 'upstream_error', error)
    expect(retryButtons(card(failed('r2', 'upstream_error', error), first).container)).toHaveLength(1)
  })

  it('reads a refusal that carries only its error code', () => {
    const error = withUpstreamTag('rejected', null, 'invalid_request_error')
    const first = failed('r1', 'upstream_error', error)
    expect(retryButtons(card(failed('r2', 'upstream_error', error), first).container)).toHaveLength(0)
  })

  it('keeps continue for a failure a retry can fix in another category', () => {
    const error = withUpstreamTag('fetch failed', 502)
    const first = failed('r1', 'transport_unavailable', error)
    expect(retryButtons(card(failed('r2', 'transport_unavailable', error), first).container)).toHaveLength(1)
  })

  it('looks past a notice between two failures', () => {
    const first = failed('r1', 'upstream_error', RAW)
    const notice: Round = { ...failed('n1', null, null), status: 'done', bubbles: [{ kind: 'notice', text: '临时会话做完了', refTaskId: null }] }
    const rounds = [first, notice, failed('r2', 'upstream_error', RAW)]
    const previous = previousTurn(rounds, 2)
    expect(previous?.id).toBe('r1')
    expect(retryButtons(card(rounds[2]!, previous).container)).toHaveLength(0)
  })
})

describe('a failure arriving live', () => {
  it('keeps its category and error when the table still says the round is running', () => {
    const live = failed('r1', 'upstream_error', RAW)
    const row: Round = { ...failed('r1', null, null), status: 'running', process: null }
    const merged = mergedOutcome(row, live)
    expect(merged.status).toBe('failed')
    expect(merged.category).toBe('upstream_error')
    expect(merged.error).toBe(RAW)
  })

  it('files a failed task under the round categories and records its wording', () => {
    const view = foldAgentEvents([
      { seq: 1, ts: '2026-12-09T08:00:00.000Z', kind: 'round.started', payload: { taskId: 't1', roundId: 'r1' } },
      { seq: 2, ts: '2026-12-09T08:00:00.001Z', kind: 'message.user', payload: { taskId: 't1', roundId: 'r1', messageId: 'm1', text: '跑' } },
      { seq: 3, ts: '2026-12-09T08:00:00.002Z', kind: 'task.failed', payload: { taskId: 't1', message: RAW, category: 'model_unavailable' } },
    ])
    expect(view.rounds[0]!.category).toBe('upstream_error')
    expect(view.rounds[0]!.error).toBe(RAW)
  })
})

describe('the status panel after a model failure', () => {
  function panel(round: Round, previous: Round | null) {
    return render(
      <MemoryRouter>
        <StatusPanel earlier={[]} tasks={[]} batch={null} context={null} pausedAt={null} failedRound={round} previousRound={previous} onStopTask={() => undefined} onStopAll={() => undefined} onRetry={() => undefined} onClose={() => undefined} />
      </MemoryRouter>,
    )
  }
  it('hides the raw wording, and stops offering continue on a repeat', () => {
    const first = failed('r1', 'upstream_error', RAW)
    const view = panel(failed('r2', 'upstream_error', RAW), first)
    expect(view.container.textContent).not.toContain('invalid_request_error')
    expect(retryButtons(view.container)).toHaveLength(0)
    expect(reportLinks(view.container)).toHaveLength(1)
    cleanup()
    expect(retryButtons(panel(first, null).container)).toHaveLength(1)
  })
})
