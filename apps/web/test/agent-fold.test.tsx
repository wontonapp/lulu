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
  event(4, 'tool.call', { roundId: 'r1', callId: 'c1', name: 'file_read', args: { path: 'a.ts' } }),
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

  it('does not repeat text that moved into the final bubble', () => {
    const all = [...first, ...later, event(6, 'task.token', { roundId: 'r1', text: '做完了' }), event(7, 'message.bubble', { roundId: 'r1', messageId: 'b1', type: 'text', text: '这就做做完了' })]
    const view = foldAgentEvents(all)
    const round = view.rounds[0]!
    expect(round.process!.steps.map((step) => step.key)).toEqual(['c1'])
    expect(round.bubbles.filter((bubble) => bubble.kind === 'text')).toHaveLength(1)
  })

  it('follows deliver, page and removal without keeping either deliverable', () => {
    const all = [...first,
      event(3, 'message.bubble', { roundId: 'r1', messageId: 'd1', type: 'deliverable', deliverableId: 'x', text: 'index.html', deliverableSize: 1, deliverableMime: 'text/html' }),
      event(4, 'deliverable.created', { taskId: 't1', deliverableId: 'x', name: 'index.html', path: 'public/index.html', size: 1, mime: 'text/html' }),
      event(5, 'message.bubble', { roundId: 'r1', messageId: 'p1', type: 'page', pageId: 'page-1', text: '页面' }),
      event(6, 'message.bubble.removed', { roundId: 'r1', messageId: 'd1' }),
      event(7, 'preview.ready', { roundId: 'r1', url: '/p', path: '/index.html', expiresAt: 1, pageId: 'page-1' }),
    ]
    const view = foldAgentEvents(all)
    expect(view.rounds[0]!.bubbles.map((bubble) => bubble.kind)).toEqual(['page'])
    expect(view.removedBubbles.has('d1')).toBe(true)
  })

  it('keeps only the image bubble when its deliverable later arrives', () => {
    const view = foldAgentEvents([...first,
      event(3, 'message.bubble', { roundId: 'r1', messageId: 'i1', type: 'deliverable', deliverableId: 'img', text: 'chart.png', deliverableMime: 'image/png' }),
      event(4, 'deliverable.created', { taskId: 't1', deliverableId: 'img', name: 'chart.png', path: 'chart.png', size: 2, mime: 'image/png' }),
    ])
    expect(view.rounds[0]!.bubbles.map((bubble) => bubble.kind)).toEqual(['image'])
    const image = view.rounds[0]!.bubbles[0]
    expect(image?.kind === 'image' ? image.images.map((one) => one.id) : []).toEqual(['img'])
  })

  it('remembers a removal that arrives before the round', () => {
    const view = foldAgentEvents([event(1, 'message.bubble.removed', { roundId: 'gone', messageId: 'd2' })])
    expect(view.removedBubbles.has('d2')).toBe(true)
  })

  it('starts clean when the chat changes', () => {
    const props = { events: [...first, event(3, 'message.bubble.removed', { roundId: 'r1', messageId: 'd3' })], version: 1, task: 't1' }
    const { result, rerender } = renderHook((p: typeof props) => useAgentFold({ events: p.events, version: p.version }, p.task), { initialProps: props })
    expect(result.current.removedBubbles.size).toBe(1)
    rerender({ events: [], version: 2, task: 't2' })
    expect(result.current.rounds).toEqual([])
    expect(result.current.removedBubbles.size).toBe(0)
  })
})

describe('two writers in one round', () => {
  it('buffers text per message so a foreground line does not glue onto the loop', () => {
    const events = [
      event(1, 'message.user', { roundId: 'r1', text: '跑个长命令' }),
      event(2, 'round.started', { roundId: 'r1' }),
      event(3, 'task.token', { roundId: 'r1', messageId: 'loop', text: '甲一' }),
      event(4, 'message.assistant', { roundId: 'r1', messageId: 'quick', state: 'start' }),
      event(5, 'task.token', { roundId: 'r1', messageId: 'quick', text: '乙一' }),
      event(6, 'task.token', { roundId: 'r1', messageId: 'loop', text: '甲二' }),
      event(7, 'message.assistant', { roundId: 'r1', messageId: 'quick', state: 'end' }),
      event(8, 'round.finished', { roundId: 'r1', status: 'done', tools: 0, durationMs: 1, ok: true }),
    ]
    const view = foldAgentEvents(events)
    const texts = view.rounds[0]!.bubbles.flatMap((bubble) => (bubble.kind === 'text' ? [bubble.text] : []))
    expect(texts).toContain('乙一')
    expect(texts).toContain('甲一甲二')
    expect(texts.some((text) => text.includes('乙一甲二'))).toBe(false)
  })
})

describe('tool categories', () => {
  it('treats file writes and edits as code, not plain reads', () => {
    const events = [event(1, 'round.started', { roundId: 'r1' }), event(2, 'tool.call', { roundId: 'r1', callId: 'c1', name: 'file_write', args: { path: 'a.ts' } })]
    const view = foldAgentEvents(events)
    expect(view.rounds[0]!.process!.tools[0]!.category).toBe('code')
  })
})

describe('steps in the Agent’s own scratch folder', () => {
  const texts = (path: string): string[] =>
    foldAgentEvents([event(1, 'round.started', { roundId: 'r1' }), event(2, 'tool.call', { roundId: 'r1', callId: 'c1', name: 'file_read', args: { path } })]).rounds[0]!.process!.steps.map((step) => step.text)

  it('never name the file', () => {
    for (const path of ['.work/context/tool-call_34d45b8.json', '/workspace/.work/context/tool-1.txt', '.work/plan.md']) {
      expect(texts(path).join(' ')).not.toMatch(/tool-|plan\.md|\.work/)
    }
  })

  it('still name a file the reader owns', () => {
    expect(texts('notes/今日简报.md').join(' ')).toContain('今日简报.md')
  })
})

describe('seen', () => {
  it('shows a seen mark until the round or task ends', () => {
    const base = [event(1, 'message.user', { roundId: 'r1', text: '在吗' }), event(2, 'round.started', { roundId: 'r1' })]
    const seen = event(3, 'message.seen', { messageId: 'm1', agentId: 'a1' })
    expect(foldAgentEvents([...base, seen]).seen?.messageId).toBe('m1')
    expect(foldAgentEvents([...base, seen, event(4, 'round.finished', { roundId: 'r1', status: 'done', tools: 0, durationMs: 1, ok: true })]).seen).toBeNull()
    expect(foldAgentEvents([...base, seen, event(5, 'task.status', { status: 'cancelled' })]).seen).toBeNull()
  })

  it('keeps a newer message seen while the previous round settles', () => {
    const events = [
      event(1, 'round.started', { roundId: 'r1' }),
      event(2, 'message.user', { roundId: 'r1', messageId: 'm1', text: '在吗' }),
      event(3, 'message.seen', { messageId: 'm1', agentId: 'a1' }),
      event(4, 'round.started', { roundId: 'r2' }),
      event(5, 'message.user', { roundId: 'r2', messageId: 'm2', text: '再问一句' }),
      event(6, 'message.seen', { messageId: 'm2', agentId: 'a1' }),
      event(7, 'round.finished', { roundId: 'r1', status: 'failed', tools: 0, durationMs: 3, ok: false, category: 'upstream_error' }),
    ]
    expect(foldAgentEvents(events).seen?.messageId).toBe('m2')
  })
})

describe('ask options', () => {
  it('keeps the options when the bubble event follows the ask without them', () => {
    const events = [
      event(1, 'round.started', { roundId: 'r1' }),
      event(2, 'ask.user', { roundId: 'r1', questionId: 'q1', question: '装哪个？', options: ['装「a」', '先不装'] }),
      event(3, 'message.bubble', { roundId: 'r1', messageId: 'b1', type: 'ask', text: '装哪个？', questionId: 'q1' }),
    ]
    expect(foldAgentEvents(events).ask).toMatchObject({ questionId: 'q1', options: ['装「a」', '先不装'] })
  })

  it('keeps the recommend card when the bubble follows without it', () => {
    const recommend = { proposalId: 'p1', expiresAt: '2030-01-01T00:00:00.000Z', items: [{ source: 's', ref: 'r', kind: 'skill', title: 't', subtitle: '', description: '', license: '', needsToken: 'no', writes: 'yes', detailUrl: '/settings/connect/s/r', installUrl: '/settings/connect/install/s/r', sourceUrl: '', reason: 'why' }] }
    const events = [
      event(1, 'round.started', { roundId: 'r1' }),
      event(2, 'ask.user', { roundId: 'r1', questionId: 'q1', question: '装哪个？', recommend }),
      event(3, 'message.bubble', { roundId: 'r1', messageId: 'b1', type: 'ask', text: '装哪个？', questionId: 'q1' }),
    ]
    expect(foldAgentEvents(events).ask?.recommend?.proposalId).toBe('p1')
  })

  it('takes options from the ask event even after the bubble', () => {
    const events = [
      event(1, 'round.started', { roundId: 'r1' }),
      event(2, 'message.bubble', { roundId: 'r1', messageId: 'b1', type: 'ask', text: '装哪个？', questionId: 'q1' }),
      event(3, 'ask.user', { roundId: 'r1', questionId: 'q1', question: '装哪个？', options: ['装「a」', '先不装'] }),
    ]
    expect(foldAgentEvents(events).ask?.options).toEqual(['装「a」', '先不装'])
  })
})
