import { describe, expect, it } from 'vitest'

import { firstGrapheme } from '../src/features/groups/group-avatar'

describe('firstGrapheme', () => {
  it('keeps an emoji and a surrogate pair whole', () => {
    expect(firstGrapheme('🐱猫')).toBe('🐱')
    expect(firstGrapheme('𠮷田')).toBe('𠮮'.replace('𠮮', '𠮷'))
    expect(firstGrapheme('👨‍👩‍👧 家')).toBe('👨‍👩‍👧')
    expect(firstGrapheme('小猫')).toBe('小')
  })
})
