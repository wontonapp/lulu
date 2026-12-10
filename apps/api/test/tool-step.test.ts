import { describe, expect, it } from 'vitest'

import { toolStep } from '../src/agent-activity.js'

describe('what a file step tells the reader', () => {
  it.each([
    ['.work/context/tool-abc.json', 'context'],
    ['./.work/context/tool-abc.txt', 'context'],
    ['/workspace/.work/context/tool-abc.json', 'context'],
    ['.work/plan.md', 'file'],
    ['.work/tmp/tool-call_1.json', 'file'],
  ])('keeps the Agent’s own scratch file %s to itself', (path, kind) => {
    expect(toolStep('file_read', { path })).toEqual({ kind, target: null })
  })

  it('still names a file the reader owns', () => {
    expect(toolStep('file_read', { path: 'notes/今日简报.md' })).toEqual({ kind: 'file', target: { kind: 'file', name: '今日简报.md' } })
  })
})
