import { describe, expect, it } from 'vitest'

import { EMPTY_VIEW, type TaskView, type TurnPart } from '../src/lib/task-view'
import { dedupePreviews, toThreadMessages } from '../src/lib/thread-messages'

const ts = '2026-12-03T08:00:00.000Z'

describe('preview cards', () => {
  it('keeps only the newest card per site', () => {
    const parts: TurnPart[] = [
      { kind: 'preview', url: 'http://x/p/1/a.html?old', path: '/a.html', expiresAt: 1 },
      { kind: 'preview', url: 'http://x/p/1/b.html', path: '/b.html', expiresAt: 2 },
      { kind: 'preview', url: 'http://x/p/1/a.html?new', path: '/a.html', expiresAt: 3 },
    ]
    expect(dedupePreviews(parts).map((part) => (part.kind === 'preview' ? part.url : ''))).toEqual([
      'http://x/p/1/b.html',
      'http://x/p/1/a.html?new',
    ])
  })

  it('uses the worked duration passed by the caller for the process header', () => {
    const view: TaskView = {
      ...EMPTY_VIEW,
      status: 'done',
      firstTs: ts,
      lastTs: ts,
      turns: [
        {
          id: 't1',
          ts,
          user: { messageId: 'u1', text: '做一个网页', attachments: [], ts, seq: 1 },
          parts: [
            { kind: 'tool', callId: 'c1' },
            { kind: 'text', messageId: 'm1', text: '做完了', seq: 2 },
          ],
        },
        {
          id: 't2',
          ts: '2026-12-03T09:00:00.000Z',
          user: { messageId: 'u2', text: '再改一下', attachments: [], ts: '2026-12-03T09:00:00.000Z', seq: 3 },
          parts: [{ kind: 'text', messageId: 'm2', text: '改好了', seq: 4 }],
        },
      ],
      tools: { c1: { callId: 'c1', name: 'file.write', args: {}, seq: 2, ts, stepId: null, done: true, ok: true, output: '' } },
    }
    const first = toThreadMessages(view, false, false, [12_000, 5_000])[1]
    const process = (first?.content as { type: string; data?: { durationMs: number } }[]).find((part) => part.type === 'data-process')
    expect(process?.data?.durationMs).toBe(12_000)
  })
})
