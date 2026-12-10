import { expect, it } from 'vitest'

import type { Bubble } from '../src/features/agents/model'
import { sameBubble } from '../src/features/agents/same-bubble'

it('knows a question for the owner replayed by the stream as the one already stored', () => {
  const stored: Bubble = { kind: 'owner_ask', requestId: 'q1', question: '回他吗' }
  expect(sameBubble(stored, { kind: 'owner_ask', requestId: 'q1', question: '回他吗' })).toBe(true)
  expect(sameBubble(stored, { kind: 'owner_ask', requestId: 'q2', question: '回他吗' })).toBe(false)
})

it('never matches across kinds', () => {
  expect(sameBubble({ kind: 'text', text: 'a' }, { kind: 'notice', text: 'a', refTaskId: null })).toBe(false)
})
