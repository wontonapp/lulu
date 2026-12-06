import { describe, expect, it } from 'vitest'

import { findTool, validateToolArgs } from '../src/tools.js'

describe('cobuild tools', () => {
  it('registers every role tool', () => {
    for (const name of [
      'cobuild.submit', 'cobuild.sync', 'cobuild.status', 'cobuild.diff', 'cobuild.preview',
      'cobuild.merge', 'cobuild.reject', 'cobuild.to_vote', 'cobuild.open_check', 'cobuild.board',
      'cobuild.card_accept', 'cobuild.card_reject', 'cobuild.card_merge', 'cobuild.card_update',
      'cobuild.hall', 'cobuild.vote_open', 'cobuild.vote_close', 'cobuild.report', 'cobuild.rollback',
      'cobuild.close',
    ]) {
      expect(findTool(name), name).toBeDefined()
    }
  })

  it('requires ids and short reasons', () => {
    const merge = findTool('cobuild.merge')!
    expect(validateToolArgs(merge, {}).ok).toBe(false)
    expect(validateToolArgs(merge, { submissionId: 's' }).ok).toBe(true)
    expect(validateToolArgs(merge, { submissionId: 's', extra: 1 }).ok).toBe(false)
    const reject = findTool('cobuild.reject')!
    expect(validateToolArgs(reject, { submissionId: 's', reason: 'x', flag: true }).ok).toBe(true)
    expect(validateToolArgs(reject, { submissionId: 's', reason: 'x', flag: 'yes' }).ok).toBe(false)
  })

  it('limits vote kinds', () => {
    const vote = findTool('cobuild.vote_open')!
    expect(validateToolArgs(vote, { kind: 'contest', options: [] }).ok).toBe(true)
    expect(validateToolArgs(vote, { kind: 'other', options: [] }).ok).toBe(false)
  })
})
