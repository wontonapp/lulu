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
})
