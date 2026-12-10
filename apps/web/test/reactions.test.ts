import { describe, expect, it } from 'vitest'

import { applyEvent, EMPTY_VIEW, type WireEvent } from '../src/lib/task-view'
import { toThreadMessages } from '../src/lib/thread-messages'

const ts = '2026-12-07T08:00:00.000Z'
let seq = 0

function event(kind: string, payload: Record<string, unknown>): WireEvent {
  seq += 1
  return { seq, ts, kind, payload }
}

function opened(prompt = '在吗') {
  return applyEvent(EMPTY_VIEW, event('message.user', { taskId: 't', messageId: 'u1', text: prompt }))
}

describe('message reactions in the live view', () => {
  it('sits under the sentence it answers and replaces the same lulu’s older one', () => {
    let view = applyEvent(opened(), event('message.reaction', { taskId: 't', messageId: 'u1', agentUserId: 'a1', emoji: '👍', agentName: '小白的噜噜', image: null }))
    view = applyEvent(view, event('message.reaction', { taskId: 't', messageId: 'u1', agentUserId: 'a1', emoji: '🎉', agentName: '小白的噜噜', image: null }))
    view = applyEvent(view, event('message.reaction', { taskId: 't', messageId: 'u1', agentUserId: 'a2', emoji: '👍', agentName: '阿木的噜噜', image: null }))
    expect(view.turns[0]?.user?.reactions).toEqual([
      { emoji: '🎉', agent: { userId: 'a1', name: '小白的噜噜', image: null } },
      { emoji: '👍', agent: { userId: 'a2', name: '阿木的噜噜', image: null } },
    ])
    const [message] = toThreadMessages(view, false)
    expect(message?.metadata?.custom).toMatchObject({ reactions: view.turns[0]?.user?.reactions })
  })

  it('hides the emoji line while it streams and drops it at the end', () => {
    let view = opened()
    view = applyEvent(view, event('message.assistant', { taskId: 't', messageId: 'm1', state: 'start' }))
    view = applyEvent(view, event('task.token', { taskId: 't', messageId: 'm1', text: '👍' }))
    expect((view.turns[0]?.parts[0] as { text?: string } | undefined)?.text).toBe('')
    view = applyEvent(view, event('task.token', { taskId: 't', messageId: 'm1', text: '\n收到' }))
    expect((view.turns[0]?.parts[0] as { text?: string } | undefined)?.text).toBe('收到')
    view = applyEvent(view, event('message.assistant', { taskId: 't', messageId: 'm1', state: 'end' }))
    expect((view.turns[0]?.parts[0] as { text?: string } | undefined)?.text).toBe('收到')
  })

  it('keeps an inline emoji as text', () => {
    let view = opened()
    view = applyEvent(view, event('task.token', { taskId: 't', messageId: 'm1', text: '😀 今天不错' }))
    expect((view.turns[0]?.parts[0] as { text?: string } | undefined)?.text).toBe('😀 今天不错')
  })
})

describe('a turn that calls a tool between two texts', () => {
  const textOf = (view: ReturnType<typeof opened>, id: string): string => {
    const part = view.turns[0]?.parts.find((one) => one.kind === 'text' && one.messageId === id)
    return part?.kind === 'text' ? part.text : '(missing)'
  }

  it('keeps streaming the whole second text and does not touch the first', () => {
    let view = opened()
    view = applyEvent(view, event('message.assistant', { taskId: 't', messageId: 'm1', state: 'start' }))
    view = applyEvent(view, event('task.token', { taskId: 't', messageId: 'm1', text: '👍\n我查一下' }))
    view = applyEvent(view, event('tool.call', { taskId: 't', callId: 'c1', name: 'web_search', args: {} }))
    view = applyEvent(view, event('task.token', { taskId: 't', messageId: 'm2', text: '上' }))
    view = applyEvent(view, event('task.token', { taskId: 't', messageId: 'm2', text: '海今天晴' }))
    expect(textOf(view, 'm1')).toBe('我查一下')
    expect(textOf(view, 'm2')).toBe('上海今天晴')
    view = applyEvent(view, event('message.assistant', { taskId: 't', messageId: 'm2', state: 'end' }))
    expect(textOf(view, 'm2')).toBe('上海今天晴')
  })

  it('finalizes an emoji-only first text when its own message ends', () => {
    let view = opened()
    view = applyEvent(view, event('message.assistant', { taskId: 't', messageId: 'm1', state: 'start' }))
    view = applyEvent(view, event('task.token', { taskId: 't', messageId: 'm1', text: '👍' }))
    view = applyEvent(view, event('message.assistant', { taskId: 't', messageId: 'm1', state: 'end' }))
    expect(textOf(view, 'm1')).toBe('')
  })
})

describe('merging a live round with a cached page', () => {
  it('keeps reactions from both sides, newest per lulu', async () => {
    const { mergeRoundUser } = await import('../src/features/agents/history')
    const at = new Date().toISOString()
    const merged = mergeRoundUser(
      { id: 'u1', text: '在吗', attachments: [], at, reactions: [{ emoji: '👍', agent: { userId: 'a1', name: '小白的噜噜', image: null } }] },
      { id: 'u1', text: '在吗', attachments: [], at, reactions: [
        { emoji: '🎉', agent: { userId: 'a1', name: '小白的噜噜', image: null } },
        { emoji: '👋', agent: { userId: 'a2', name: '阿木的噜噜', image: null } },
      ] },
    )
    expect(merged?.reactions).toEqual([
      { emoji: '🎉', agent: { userId: 'a1', name: '小白的噜噜', image: null } },
      { emoji: '👋', agent: { userId: 'a2', name: '阿木的噜噜', image: null } },
    ])
  })

  it('keeps the live line when history has none', async () => {
    const { mergeRoundUser } = await import('../src/features/agents/history')
    const live = { id: 'u1', text: '在吗', attachments: [], reactions: [] }
    expect(mergeRoundUser(null, live)).toBe(live)
    expect(mergeRoundUser(live, null)).toBe(live)
  })
})

describe('agent view with a tool between texts', () => {
  it('does not lock the emoji parse on an empty message start', async () => {
    const { foldAgentEvents } = await import('../src/features/agents/view')
    const base = { seq: 0, ts, kind: '' }
    let seq = 0
    const e = (kind: string, payload: Record<string, unknown>) => ({ ...base, seq: (seq += 1), kind, payload })
    const view = foldAgentEvents([
      e('message.user', { taskId: 't', roundId: 'r1', messageId: 'u1', text: '在吗' }),
      e('message.assistant', { taskId: 't', roundId: 'r1', messageId: 'm1', state: 'start' }),
      e('task.token', { taskId: 't', roundId: 'r1', messageId: 'm1', text: '👍\n先查一下' }),
      e('tool.call', { taskId: 't', roundId: 'r1', callId: 'c1', name: 'web_search', args: {} }),
      e('task.token', { taskId: 't', roundId: 'r1', messageId: 'm2', text: '结果' }),
      e('round.finished', { taskId: 't', roundId: 'r1', status: 'done', tools: 1, durationMs: 1, ok: true }),
    ])
    const round = view.rounds[0]!
    expect(round.process?.steps.filter((step) => step.key.startsWith('text-')).map((step) => step.text)).toEqual(['先查一下'])
    expect(round.bubbles).toEqual([{ kind: 'text', text: '结果' }])
  })
})
