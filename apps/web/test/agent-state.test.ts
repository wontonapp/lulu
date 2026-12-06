import { describe, expect, it } from 'vitest'

import { agentStateFrom, agentStateOf } from '../src/features/agents/model'

describe('agent state', () => {
  it('shows working while a side chat runs', () => {
    expect(agentStateOf({ busy: false, waiting: false, taskStatuses: [], sideStatuses: ['running'], fallback: 'idle' })).toBe('working')
  })

  it('lets waiting win over running', () => {
    expect(agentStateOf({ busy: true, waiting: false, taskStatuses: [], sideStatuses: ['waiting_user'], fallback: 'idle' })).toBe('waiting')
  })

  it('stays idle only when nothing runs', () => {
    expect(agentStateOf({ busy: false, waiting: false, taskStatuses: ['done'], sideStatuses: ['done'], fallback: 'idle' })).toBe('idle')
  })

  it('follows the open stream: running beats a stale idle, a finished task is idle', () => {
    expect(agentStateFrom('running', 'idle')).toBe('working')
    expect(agentStateFrom('waiting_user', 'working')).toBe('waiting')
    expect(agentStateFrom('done', 'working')).toBe('idle')
    expect(agentStateFrom('failed', 'idle')).toBe('idle')
  })

  it('keeps the stream state when no task status is known yet', () => {
    expect(agentStateFrom(null, 'thinking')).toBe('thinking')
    expect(agentStateFrom(null, 'unknown')).toBe('unknown')
  })
})
