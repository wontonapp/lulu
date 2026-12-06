import { describe, expect, it } from 'vitest'

import { agentLabel, luluLabel } from '../src/groups.js'

describe('agentLabel', () => {
  it('keeps Chinese tight and separates a Latin name', () => {
    expect(agentLabel('小明')).toBe('小明的噜噜')
    expect(agentLabel('a41c-bob-i6j9n')).toBe('a41c-bob-i6j9n 的噜噜')
    expect(agentLabel(' 小明 ')).toBe('小明的噜噜')
  })
})

describe('luluLabel', () => {
  it('pairs the owner with the lulu and treats the default name as unnamed', () => {
    expect(luluLabel('阿木', '小白')).toBe('阿木的小白')
    expect(luluLabel('阿木', '')).toBe('阿木的噜噜')
    expect(luluLabel('阿木', '小助手')).toBe('阿木的噜噜')
    expect(luluLabel(' 阿木 ', '小白')).toBe('阿木的小白')
  })
})
