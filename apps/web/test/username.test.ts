import { describe, expect, it } from 'vitest'

import { USERNAME_RULE, usernameError } from '@cellar/shared'

describe('username rule', () => {
  it.each([
    ['az', false],
    ['q4x', true],
    ['q4.visual', true],
    ['q4_visual', true],
    ['q4-visual', true],
    ['_q4', false],
    ['Q4', false],
    ['a'.repeat(40), true],
    ['a'.repeat(41), false],
    ['q4 bad', false],
  ])('%s → %s', (name, valid) => {
    expect(usernameError(name) === null).toBe(valid)
  })

  it('returns the shared rule for a bad name', () => {
    expect(USERNAME_RULE).not.toBe('')
    expect(usernameError('!!')).toBe(USERNAME_RULE)
  })
})
