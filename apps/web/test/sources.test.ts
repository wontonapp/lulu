import { describe, expect, it } from 'vitest'

import { EMPTY_VIEW, type TaskView } from '../src/lib/task-view'
import { toThreadMessages } from '../src/lib/thread-messages'

const ts = '2026-12-03T08:00:00.000Z'

function view(text: string, results = [{ title: '天气', url: 'https://example.com/weather' }, { title: '另一个', url: 'https://example.com/b' }]): TaskView {
  return {
    ...EMPTY_VIEW,
    status: 'done',
    firstTs: ts,
    lastTs: ts,
    turns: [
      {
        id: 't1',
        ts,
        user: { messageId: 'u1', text: '今天上海天气', attachments: [], reactions: [], ts, seq: 1 },
        parts: [{ kind: 'tool', callId: 'c1' }, { kind: 'text', messageId: 'm1', text }],
      },
    ],
    tools: {
      c1: { callId: 'c1', name: 'web_search', args: { query: '上海天气' }, seq: 1, ts, stepId: null, done: true, ok: true, result: { query: '上海天气', results }, output: '' },
    },
  }
}

function partsOf(taskView: TaskView): Array<{ type: string; data?: unknown }> {
  const message = toThreadMessages(taskView, false).find((row) => row.role === 'assistant')
  return (message?.content ?? []) as Array<{ type: string; data?: unknown }>
}

describe('sources under an answer', () => {
  it('lists the search results an answer numbers with [n], up to the highest number', () => {
    const sources = partsOf(view('上海今天 12℃，阴。[1]')).find((part) => part.type === 'data-sources')
    expect(sources?.data).toEqual({ sources: [{ title: '天气', url: 'https://example.com/weather' }] })
  })

  it('drops the number when the turn has no search to list', () => {
    const bare = { ...view('明早八点提醒你带伞。 [1]'), tools: {} }
    const parts = partsOf(bare)
    expect((parts.find((part) => part.type === 'text')! as unknown as { text: string }).text).toBe('明早八点提醒你带伞。')
    expect(parts.some((part) => part.type === 'data-sources')).toBe(false)
  })

  it('keeps code indentation and indexes while dropping outside markers', () => {
    const text = '```python\ndef f(items):\n    return items[0] + items[1]\n```\n\n见 `arr[0]` 和 [[1]]。[1]'
    const textPart = partsOf({ ...view(text), tools: {} }).find((part) => part.type === 'text')! as unknown as { text: string }
    expect(textPart.text).toBe('```python\ndef f(items):\n    return items[0] + items[1]\n```\n\n见 `arr[0]` 和 [[1]]。')
  })

  it('clears a marker right after Chinese text', () => {
    const textPart = partsOf({ ...view('明早提醒你带伞[1]。'), tools: {} }).find((part) => part.type === 'text')! as unknown as { text: string }
    expect(textPart.text).toBe('明早提醒你带伞。')
  })

  it('only eats the space the marker leaves behind', () => {
    const textPart = partsOf({ ...view('甲 [1] 乙 [2] 丙'), tools: {} }).find((part) => part.type === 'text')! as unknown as { text: string }
    expect(textPart.text).toBe('甲 乙 丙')
  })

  it('stays quiet when the answer cites nothing', () => {
    expect(partsOf(view('今天要出门的话带件外套。')).some((part) => part.type === 'data-sources')).toBe(false)
  })

  it('drops a “来源：” paragraph the model wrote itself, keeping its numbers', () => {
    const parts = partsOf(view('上海今天 12℃。[1]\n\n来源：[1] 天气 [2] 另一个 [3] 三'))
    const text = parts.find((part) => part.type === 'text')! as unknown as { text: string }
    expect(text.text).toBe('上海今天 12℃。[1]')
    expect(parts.some((part) => part.type === 'data-sources')).toBe(true)
  })

  it('drops a trailing bare “[n] url” list too', () => {
    const parts = partsOf(view('上海今天 12℃。[1]\n\n[1] https://example.com/weather\n[2] https://example.com/b'))
    const text = parts.find((part) => part.type === 'text')! as unknown as { text: string }
    expect(text.text).toBe('上海今天 12℃。[1]')
    expect(parts.some((part) => part.type === 'data-sources')).toBe(true)
  })

  it('keeps a short prose “来源：” closing sentence with only a couple of refs', () => {
    const parts = partsOf(view('上海今天 12℃。[1]\n\n来源：以上来自天气站 [1][2]，想细看告诉我。'))
    const text = parts.find((part) => part.type === 'text')! as unknown as { text: string }
    expect(text.text).toContain('想细看告诉我')
  })
})
