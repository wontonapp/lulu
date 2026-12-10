import { describe, expect, it } from 'vitest'

import { tintFizz } from '@/features/chat/read-water/tint'

describe('tintFizz', () => {
  it('stays the same for a seq across renders', () => {
    for (const seq of [1, 7, 42, 300]) expect(tintFizz(seq)).toBe(tintFizz(seq))
    expect(tintFizz('c0ffee-0')).toBe(tintFizz('c0ffee-0'))
  })

  it('picks about one bubble in six', () => {
    let hits = 0
    for (let seq = 1; seq <= 600; seq += 1) if (tintFizz(seq)) hits += 1
    expect(hits / 600).toBeGreaterThan(0.12)
    expect(hits / 600).toBeLessThan(0.21)
  })
})
