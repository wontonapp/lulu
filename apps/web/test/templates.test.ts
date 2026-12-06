import { describe, expect, it } from 'vitest'

import { chooseTemplates } from '../src/features/templates/template-cards'
import type { Template } from '../src/lib/types'

function template(id: string, owner: string | null, builtin = false): Template {
  return {
    id,
    title: id,
    description: '',
    prompt: '提示',
    slot: null,
    icon: null,
    builtin,
    public: !builtin,
    uses: 0,
    owner,
    createdAt: new Date(0).toISOString(),
  }
}

const builtins = Array.from({ length: 10 }, (_, index) => template(`b${index}`, null, true))

describe('template draw', () => {
  it('always takes one own template when the user saved any', () => {
    const own = [template('mine', 'u1')]
    for (let run = 0; run < 50; run++) {
      const cards = chooseTemplates([...builtins, ...own], 'u1')
      expect(cards).toHaveLength(3)
      expect(cards.map((card) => card.id)).toContain('mine')
      expect(new Set(cards.map((card) => card.id)).size).toBe(3)
      expect(cards.every((card) => card.builtin || card.owner === 'u1')).toBe(true)
    }
  })

  it('avoids the cards already shown when the pool allows', () => {
    const shown = new Set(['b0', 'b1', 'b2'])
    for (let run = 0; run < 20; run++) {
      const cards = chooseTemplates(builtins, undefined, shown)
      expect(cards).toHaveLength(3)
      expect(cards.some((card) => shown.has(card.id))).toBe(false)
    }
  })

  it('falls back to repeats only when the pool is too small', () => {
    const small = builtins.slice(0, 3)
    expect(chooseTemplates(small, undefined, new Set(small.map((card) => card.id))).map((card) => card.id).sort()).toEqual(['b0', 'b1', 'b2'])
  })
})
