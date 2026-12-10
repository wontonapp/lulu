import { describe, expect, it } from 'vitest'

import { foldEvents, type WireEvent } from '../src/lib/task-view'
import { toThreadMessages } from '../src/lib/thread-messages'

let seq = 0
const ev = (kind: string, payload: Record<string, unknown>): WireEvent => ({
  seq: ++seq,
  ts: new Date(Date.UTC(2026, 11, 9, 0, 0, seq)).toISOString(),
  kind,
  payload: { taskId: 't1', ...payload },
})

const ANSWER = '已经整理好了：本月一共花了 1010 元，其中交通 320、餐饮 210、住宿 480。'

describe('rows that can carry the unread anchor', () => {
  it('keeps the message whose text moved into the summary card on a row', () => {
    seq = 0
    const view = foldEvents([
      ev('message.user', { messageId: 'u1', roundId: 'r1', text: '汇总一下账单' }),
      ev('message.bubble', { type: 'text', messageId: 'a1', text: ANSWER }),
      ev('tool.call', { callId: 'c1', name: 'task_finish', args: { summary: ANSWER } }),
      ev('tool.result', { callId: 'c1', ok: true }),
    ])
    const rows = toThreadMessages(view, false)
    const carried = rows.flatMap((row) => ((row.metadata as { custom?: { messageIds?: string[] } } | undefined)?.custom?.messageIds ?? []))
    expect(carried).toContain('a1')
  })

  it('reports the folded message seq so reading can catch up with it', () => {
    seq = 0
    const view = foldEvents([
      ev('message.user', { messageId: 'u1', roundId: 'r1', text: '汇总一下账单' }),
      ev('message.bubble', { type: 'text', messageId: 'a1', text: ANSWER }),
      ev('tool.call', { callId: 'c1', name: 'task_finish', args: { summary: ANSWER } }),
      ev('tool.result', { callId: 'c1', ok: true }),
    ])
    const rows = toThreadMessages(view, false, false, new Map([['u1', 1], ['a1', 2]]))
    const reply = rows.find((row) => row.role === 'assistant')
    expect((reply?.metadata as { custom?: { seq?: number } } | undefined)?.custom?.seq).toBe(2)
  })
})
