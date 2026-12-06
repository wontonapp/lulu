import { describe, expect, it } from 'vitest'

import { activityText, liveStatus } from '../src/features/agents/model.js'

describe('activity wording', () => {
  it('turns raw tool names into plain words', () => {
    expect(activityText('code', { kind: 'connector', name: 'shell.run' })).toBe('在跑代码')
    expect(activityText('code', { kind: 'connector', name: 'python.run' })).toBe('在跑代码')
    expect(liveStatus('working', 'code', { kind: 'connector', name: 'shell.run' })).toBe('在跑代码')
  })
})
