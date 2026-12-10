import { describe, expect, it } from 'vitest'

import { timelineModel, timeAt, workedUntil } from '../src/features/computer/timeline-model'
import type { Marker, WireEvent } from '../src/lib/task-view'

const base = 1_800_000_000_000
const event = (seq: number, kind: string, atMs: number, payload: Record<string, unknown> = {}): WireEvent => ({
  seq,
  ts: new Date(base + atMs).toISOString(),
  kind,
  payload,
})

const marker = (seq: number, kind: Marker['kind']): Marker => ({ seq, kind, label: kind, ts: '' })

describe('timeline model', () => {
  const events = [
    event(1, 'task.created', 0),
    event(2, 'task.status', 26_000, { status: 'running' }),
    event(3, 'tool.call', 40_000, { name: 'shell_run' }),
    event(4, 'tool.result', 50_000, { ok: true }),
    event(5, 'task.status', 124_000, { status: 'done' }),
    event(6, 'preview.ready', 124_000 + 75 * 60_000, { url: 'http://x/p/1/a.html' }),
  ]
  const markers = [marker(1, 'user'), marker(3, 'tool'), marker(5, 'done'), marker(6, 'tool')]

  it('measures the turn, not the queue gap or events after the finish', () => {
    const model = timelineModel(events, markers, 0)
    expect(model.totalMs).toBe(124_000)
    expect(model.endSeq).toBe(5)
    expect(model.stops.at(-1)).toBe(5)
    expect(model.stops).not.toContain(6)
  })

  it('counts time up to the cursor and stops at wait gaps', () => {
    const withWait = [
      event(1, 'task.created', 0),
      event(2, 'ask.user', 30_000),
      event(3, 'task.status', 30_000, { status: 'waiting_user' }),
      event(4, 'message.user', 3 * 60_000),
      event(5, 'task.status', 3 * 60_000 + 20_000, { status: 'done' }),
    ]
    const model = timelineModel(withWait, [marker(1, 'user'), marker(5, 'done')], 0)
    expect(model.totalMs).toBe(50_000)
    expect(workedUntil(model.windows, timeAt(withWait, 2))).toBe(30_000)
    expect(workedUntil(model.windows, timeAt(withWait, 4))).toBe(30_000)
    expect(workedUntil(model.windows, timeAt(withWait, 5))).toBe(50_000)
  })

  it('keeps an open turn running up to now for a live task', () => {
    const live = events.slice(0, 4)
    const model = timelineModel(live, markers, base + 60_000)
    expect(model.totalMs).toBe(60_000)
    expect(model.endSeq).toBe(4)
  })
})
