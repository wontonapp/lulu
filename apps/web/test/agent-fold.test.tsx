// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import type { WireEvent } from '../src/lib/task-view'
import { foldAgentEvents, useAgentFold } from '../src/features/agents/view'

const event = (seq: number, kind: string, payload: Record<string, unknown>): WireEvent => ({
  seq,
  ts: `2026-12-01T00:00:0${seq}.000Z`,
  kind,
  payload,
})

const first = [event(1, 'message.user', { roundId: 'r1', text: '做个页面' }), event(2, 'round.started', { roundId: 'r1' })]
const later = [
  event(3, 'task.token', { roundId: 'r1', text: '这就做' }),
  event(4, 'tool.call', { roundId: 'r1', callId: 'c1', name: 'file.read', args: { path: 'a.ts' } }),
  event(5, 'tool.result', { roundId: 'r1', callId: 'c1' }),
]

describe('incremental agent fold', () => {
  it('matches a full fold as events arrive in batches', () => {
    const props = { events: first, version: 1, task: 't1' }
    const { result, rerender } = renderHook((p: typeof props) => useAgentFold({ events: p.events, version: p.version }, p.task), { initialProps: props })
    expect(result.current.rounds).toHaveLength(1)

    rerender({ events: [...first, ...later], version: 2, task: 't1' })
    expect(result.current).toEqual(foldAgentEvents([...first, ...later]))
    expect(result.current.rounds[0]!.process!.steps.map((step) => step.key)).toEqual(['text-0', 'c1'])
  })

  it('starts clean when the chat changes', () => {
    const props = { events: first, version: 1, task: 't1' }
    const { result, rerender } = renderHook((p: typeof props) => useAgentFold({ events: p.events, version: p.version }, p.task), { initialProps: props })
    rerender({ events: [], version: 2, task: 't2' })
    expect(result.current.rounds).toEqual([])
  })
})

describe('tool categories', () => {
  it('treats file writes and edits as code, not plain reads', () => {
    const events = [event(1, 'round.started', { roundId: 'r1' }), event(2, 'tool.call', { roundId: 'r1', callId: 'c1', name: 'file.write', args: { path: 'a.ts' } })]
    const view = foldAgentEvents(events)
    expect(view.rounds[0]!.process!.tools[0]!.category).toBe('code')
  })
})
