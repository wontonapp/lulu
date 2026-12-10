import { describe, expect, it } from 'vitest'

import {
  EVENT_SCHEMA_VERSION,
  createEvent,
  parseEvent,
  serializeEvent,
  summarizeEvent,
  validatePayload,
} from '../src/events.js'

describe('createEvent', () => {
  it('stamps schema version, sequence and ISO timestamp', () => {
    const event = createEvent('log', { level: 'info', message: 'hi' }, {
      seq: 4,
      id: 'evt-4',
      now: new Date('2026-01-02T03:04:05.000Z'),
    })
    expect(event).toEqual({
      v: EVENT_SCHEMA_VERSION,
      id: 'evt-4',
      seq: 4,
      ts: '2026-01-02T03:04:05.000Z',
      kind: 'log',
      payload: { level: 'info', message: 'hi' },
    })
  })
})

describe('parseEvent', () => {
  const valid = () => createEvent('task.token', { taskId: 't1', messageId: 'm1', text: 'hello' }, { seq: 1 })

  it('round-trips a serialized event', () => {
    const event = valid()
    expect(parseEvent(serializeEvent(event))).toEqual({ ok: true, event })
  })

  it('rejects malformed JSON', () => {
    expect(parseEvent('{nope')).toEqual({ ok: false, error: 'not valid JSON' })
  })

  it('rejects an unknown kind and version drift', () => {
    expect(parseEvent({ ...valid(), kind: 'nope' })).toMatchObject({ ok: false, error: 'unknown kind' })
    expect(parseEvent({ ...valid(), v: 9 })).toMatchObject({ ok: false, error: 'unsupported schema version' })
  })

  it('rejects bad meta and bad payloads', () => {
    expect(parseEvent({ ...valid(), seq: -1 })).toMatchObject({ ok: false })
    expect(parseEvent({ ...valid(), ts: 'yesterday' })).toMatchObject({ ok: false })
    expect(parseEvent({ ...valid(), payload: { taskId: 't1' } })).toMatchObject({
      ok: false,
      error: 'payload.messageId must be a string',
    })
  })

  it('round-trips a status note with null detail and expiry', () => {
    const event = createEvent('task.status_note', { taskId: 't1', agentId: 'a1', kind: 'restart', text: '继续', detail: null, expiresAt: null }, { seq: 2 })
    expect(parseEvent(serializeEvent(event))).toEqual({ ok: true, event })
  })

  it('validates a plan only with complete steps', () => {
    expect(validatePayload('plan.updated', {
      taskId: 't1',
      steps: [{ id: 's1', title: 'Search', status: 'pending' }],
    })).toBeNull()
    expect(validatePayload('plan.updated', {
      taskId: 't1',
      steps: [{ id: 's1', title: 'Search', status: 'waiting' }],
    })).toBe('each step needs id, title and a known status')
  })

  it('validates tool results and deliverable sizes', () => {
    expect(validatePayload('tool.result', { taskId: 't1', callId: 'c1', ok: 'yes' }))
      .toBe('payload.ok must be a boolean')
    expect(validatePayload('deliverable.created', {
      taskId: 't1', deliverableId: 'd1', name: 'r.md', path: 'r.md', size: 'big', mime: 'text/markdown',
    })).toBe('payload.size must be a number')
  })

  it('validates task statuses and queue positions', () => {
    expect(validatePayload('task.status', { taskId: 't1', status: 'queued', queuePosition: 2 })).toBeNull()
    expect(validatePayload('task.status', { taskId: 't1', status: 'running' })).toBeNull()
    expect(validatePayload('task.status', { taskId: 't1', status: 'planning' }))
      .toBe('payload.status must be one of queued, running, waiting_user, interrupted, done, failed, cancelled')
    expect(validatePayload('task.status', { taskId: 't1', status: 'queued', queuePosition: 'one' }))
      .toBe('payload.queuePosition must be a number')
  })
})

describe('summarizeEvent', () => {
  it('renders one-line summaries', () => {
    expect(summarizeEvent(createEvent('step.started', { taskId: 't1', stepId: 's1', title: '搜索' }, { seq: 2 })))
      .toBe('step 搜索 started')
    expect(summarizeEvent(createEvent('task.status', { taskId: 't1', status: 'queued', queuePosition: 3 }, { seq: 3 })))
      .toBe('task t1 → queued (#3)')
  })
})

describe('reasoning payloads', () => {
  it('validates the reasoning delta and its end', () => {
    expect(validatePayload('task.reasoning', { taskId: 't1', messageId: 'm1', text: '想一想' })).toBeNull()
    expect(validatePayload('task.reasoning', { taskId: 't1', messageId: 'm1' })).toBe('payload.text must be a string')
    expect(validatePayload('task.reasoning_end', { taskId: 't1', messageId: 'm1', durationMs: 1200 })).toBeNull()
    expect(validatePayload('task.reasoning_end', { taskId: 't1', messageId: 'm1', durationMs: 'fast' })).toBe('payload.durationMs must be a number')
  })

  it('summarizes reasoning events', () => {
    expect(summarizeEvent(createEvent('task.reasoning', { taskId: 't1', messageId: 'm1', text: '想一想' }, { seq: 1 }))).toBe('想一想')
    expect(summarizeEvent(createEvent('task.reasoning_end', { taskId: 't1', messageId: 'm1', durationMs: 1200 }, { seq: 2 })))
      .toBe('task t1 reasoned 1200 ms')
  })
})

describe('round and agent payloads', () => {
  const parse = (kind: Parameters<typeof createEvent>[0], payload: Record<string, unknown>) =>
    parseEvent(createEvent(kind, payload as never, { seq: 4 }))

  const cardView = { id: 'c1', kind: 'site_action', status: 'pending', title: '存一下', body: '说明', actions: [], expiresAt: 1, createdAt: 2, decidedAt: null, result: null }

  it('accepts round, bubble and agent state events', () => {
    expect(parse('round.started', { taskId: 't1', roundId: 'r1' }).ok).toBe(true)
    expect(parse('round.finished', { taskId: 't1', roundId: 'r1', status: 'done', tools: 2, durationMs: 30, ok: true }).ok).toBe(true)
    expect(parse('message.bubble', { taskId: 't1', roundId: 'r1', messageId: 'm1', type: 'text', text: 'hi' }).ok).toBe(true)
    expect(parse('message.bubble', { taskId: 't1', roundId: 'r1', messageId: 'c1', type: 'card', cardView }).ok).toBe(true)
    expect(parse('message.bubble', { taskId: 't1', roundId: 'r1', messageId: 'c1', type: 'card' }).ok).toBe(false)
    expect(parse('card.updated', { taskId: 't1', cardId: 'c1', card: cardView }).ok).toBe(true)
    expect(summarizeEvent(createEvent('card.updated', { taskId: 't1', cardId: 'c1', card: cardView }, { seq: 5 }))).toBe('card c1 updated')
    expect(parse('message.bubble.removed', { taskId: 't1', roundId: 'r1', messageId: 'm1' }).ok).toBe(true)
    expect(summarizeEvent(createEvent('message.bubble.removed', { taskId: 't1', roundId: 'r1', messageId: 'm1' }, { seq: 6 }))).toBe('removed bubble m1')
    expect(parse('agent.state', { state: 'working', tool: 'browser', since: new Date().toISOString() }).ok).toBe(true)
    expect(parse('agent.reaction', { reaction: 'happy', since: new Date().toISOString() }).ok).toBe(true)
    expect(parse('pet.clip', { petId: 'p1', clip: 'idle', mode: 'loop', since: new Date().toISOString() }).ok).toBe(true)
  })

  it('rejects unknown bubble types and states', () => {
    expect(parse('message.bubble', { taskId: 't1', roundId: 'r1', messageId: 'm1', type: 'video' }).ok).toBe(false)
    expect(parse('agent.state', { state: 'dancing', since: new Date().toISOString() }).ok).toBe(false)
    expect(parse('round.finished', { taskId: 't1', roundId: 'r1', tools: 1, durationMs: 2 }).ok).toBe(false)
  })
})

describe('card feed payloads', () => {
  const parse = (payload: Record<string, unknown>) => parseEvent(createEvent('task.card', payload as never, { seq: 8 }))

  it('accepts a card status and progress', () => {
    expect(parse({ taskId: 'main', roundId: 'r1', cardId: 'c1', title: '做网页', status: 'running', done: 2, total: 3 }).ok).toBe(true)
    expect(parse({ taskId: 'main', roundId: 'r1', cardId: 'c1', title: '做网页', status: 'done' }).ok).toBe(true)
  })

  it('rejects a foreign status or bad progress', () => {
    expect(parse({ taskId: 'main', roundId: 'r1', cardId: 'c1', title: 'x', status: 'approved' }).ok).toBe(false)
    expect(parse({ taskId: 'main', roundId: 'r1', cardId: 'c1', title: 'x', status: 'running', done: -1, total: 3 }).ok).toBe(false)
    expect(parse({ taskId: 'main', roundId: 'r1', cardId: 'c1', title: 'x', status: 'running', done: 1.5, total: 3 }).ok).toBe(false)
    expect(parse({ taskId: 'main', roundId: 'r1', title: 'x', status: 'running' }).ok).toBe(false)
  })
})

describe('round category and activity target', () => {
  const parse = (kind: Parameters<typeof createEvent>[0], payload: Record<string, unknown>) =>
    parseEvent(createEvent(kind, payload as never, { seq: 5 }))

  it('carries a round category and a working target', () => {
    expect(parse('round.finished', { taskId: 't1', roundId: 'r1', status: 'failed', tools: 0, durationMs: 1, ok: false, category: 'permission_denied' }).ok).toBe(true)
    expect(parse('round.finished', { taskId: 't1', roundId: 'r1', status: 'failed', tools: 0, durationMs: 1, ok: false, category: 'context_overflow' }).ok).toBe(true)
    expect(parse('agent.state', { state: 'working', tool: 'context', since: new Date().toISOString() }).ok).toBe(true)
    expect(parse('agent.state', { state: 'working', tool: 'browser', target: { kind: 'domain', value: 'example.com' }, since: new Date().toISOString() }).ok).toBe(true)
    expect(parse('agent.state', { state: 'working', tool: 'file', target: { kind: 'file', name: 'index.html' }, since: new Date().toISOString() }).ok).toBe(true)
    expect(parse('agent.state', { state: 'working', tool: 'search', target: { kind: 'connector', name: '飞书' }, since: new Date().toISOString() }).ok).toBe(true)
  })

  it('rejects an unknown category and a malformed target', () => {
    expect(parse('round.finished', { taskId: 't1', roundId: 'r1', tools: 0, durationMs: 1, ok: false, category: 'bad' }).ok).toBe(false)
    expect(parse('agent.state', { state: 'working', tool: 'browser', target: { kind: 'domain' }, since: new Date().toISOString() }).ok).toBe(false)
  })
})
