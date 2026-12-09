import { describe, expect, it } from 'vitest'

import { findTool, validateToolArgs } from '../src/tools.js'

describe('cobuild tools', () => {
  it('registers every role tool', () => {
    for (const name of [
      'cobuild_submit', 'cobuild_sync', 'cobuild_status', 'cobuild_diff', 'cobuild_preview',
      'cobuild_merge', 'cobuild_reject', 'cobuild_to_vote', 'cobuild_open_check', 'cobuild_board',
      'cobuild_card_accept', 'cobuild_card_reject', 'cobuild_card_merge', 'cobuild_card_update',
      'cobuild_hall', 'cobuild_vote_open', 'cobuild_vote_close', 'cobuild_report', 'cobuild_rollback',
      'cobuild_close',
    ]) {
      expect(findTool(name), name).toBeDefined()
    }
  })

  it('requires ids and short reasons', () => {
    const merge = findTool('cobuild_merge')!
    expect(validateToolArgs(merge, {}).ok).toBe(false)
    expect(validateToolArgs(merge, { submissionId: 's' }).ok).toBe(true)
    expect(validateToolArgs(merge, { submissionId: 's', extra: 1 }).ok).toBe(false)
    const reject = findTool('cobuild_reject')!
    expect(validateToolArgs(reject, { submissionId: 's', reason: 'x', flag: true }).ok).toBe(true)
    expect(validateToolArgs(reject, { submissionId: 's', reason: 'x', flag: 'yes' }).ok).toBe(false)
  })

  it('limits vote kinds', () => {
    const vote = findTool('cobuild_vote_open')!
    expect(validateToolArgs(vote, { kind: 'contest', options: [] }).ok).toBe(true)
    expect(validateToolArgs(vote, { kind: 'other', options: [] }).ok).toBe(false)
  })
})
