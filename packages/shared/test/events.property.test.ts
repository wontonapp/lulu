import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { createEvent, EVENT_KINDS, EVENT_SCHEMA_VERSION, isEventKind, parseEvent, serializeEvent, summarizeEvent, validatePayload, type EventKind, type EventPayloads } from '../src/events.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100
const text = fc.string({ maxLength: 40 })

type Sample = { [K in EventKind]: [K, EventPayloads[K]] }[EventKind]

const payloads: fc.Arbitrary<Sample>[] = [
  fc.record({ level: fc.constantFrom('info', 'warn', 'error'), message: text }).map((payload) => ['log', payload] as const),
  fc
    .record({ taskId: text, status: fc.constantFrom('queued', 'running', 'waiting_user'), queuePosition: fc.option(fc.nat({ max: 1000 }), { nil: undefined }) })
    .map((payload) => ['task.status', payload] as const),
  fc.record({ taskId: text, prompt: text }).map((payload) => ['task.created', payload] as const),
  fc.record({ taskId: text, message: text, category: fc.constantFrom('model_unavailable', 'blocked_address') }).map((payload) => ['task.failed', payload] as const),
  fc
    .record({ taskId: text, mime: fc.constant('image/jpeg'), data: text, url: fc.webUrl() })
    .map((payload) => ['browser.frame', payload] as const),
  fc
    .record({
      taskId: text,
      roundId: text,
      cardId: text,
      title: text,
      status: fc.constantFrom('queued', 'running', 'waiting_user', 'interrupted', 'done', 'failed', 'cancelled'),
      done: fc.option(fc.nat({ max: 20 }), { nil: undefined }),
      total: fc.option(fc.nat({ max: 20 }), { nil: undefined }),
    })
    .map((payload) => ['task.card', payload.done !== undefined && payload.total !== undefined ? { ...payload, done: Math.min(payload.done, payload.total) } : payload] as const),
]
const anySample = fc.oneof(...payloads)

describe('events survive their own wire format', () => {
  it('serialise and parse back to the same event', () => {
    fc.assert(
      fc.property(anySample, ([kind, payload]) => {
        expect(validatePayload(kind, payload)).toBeNull()
        const event = createEvent(kind, payload, { seq: 7 })
        const parsed = parseEvent(serializeEvent(event))
        expect(parsed.ok).toBe(true)
        if (parsed.ok) expect(parsed.event).toEqual(event)
      }),
      { numRuns: RUNS },
    )
  })

  it('rejects bad envelopes without throwing', () => {
    const cases: unknown[] = [
      null,
      42,
      'not json',
      [],
      { v: 99 },
      { v: 1, id: '', seq: 1, ts: new Date().toISOString(), kind: 'log', payload: { level: 'info', message: 'x' } },
      { v: 1, id: 'a', seq: -1, ts: new Date().toISOString(), kind: 'log', payload: { level: 'info', message: 'x' } },
      { v: 1, id: 'a', seq: 1, ts: 'nope', kind: 'log', payload: { level: 'info', message: 'x' } },
      { v: 1, id: 'a', seq: 1, ts: new Date().toISOString(), kind: 'nope', payload: {} },
      { v: 1, id: 'a', seq: 1, ts: new Date().toISOString(), kind: 'log', payload: 'x' },
    ]
    for (const [index, value] of cases.entries()) expect(parseEvent(value).ok, `case ${index}`).toBe(false)
    fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        expect(() => parseEvent(value)).not.toThrow()
      }),
      { numRuns: RUNS },
    )
  })
})

describe('event summaries', () => {
  it('always produce one non-empty line for a valid event', () => {
    fc.assert(
      fc.property(anySample, ([kind, payload]) => {
        const event = createEvent(kind, payload, { seq: 1 })
        const line = summarizeEvent(event)
        expect(line.length).toBeGreaterThan(0)
        expect(line).not.toContain('\n')
      }),
      { numRuns: RUNS },
    )
  })
})

describe('event kind guard', () => {
  it('accepts every declared kind and rejects everything else', () => {
    for (const kind of EVENT_KINDS) expect(isEventKind(kind)).toBe(true)
    fc.assert(
      fc.property(fc.string({ maxLength: 30 }), (value) => {
        expect(isEventKind(value)).toBe((EVENT_KINDS as readonly string[]).includes(value))
      }),
      { numRuns: RUNS },
    )
    for (const value of [null, undefined, 1, {}, []]) expect(isEventKind(value)).toBe(false)
  })

  it('valid payloads are exactly the ones parse accepts', () => {
    fc.assert(
      fc.property(anySample, ([kind, payload]) => {
        expect(validatePayload(kind, payload)).toBeNull()
        expect(parseEvent({ v: EVENT_SCHEMA_VERSION, id: 'i', seq: 0, ts: new Date().toISOString(), kind, payload }).ok).toBe(true)
      }),
      { numRuns: RUNS },
    )
  })
})
