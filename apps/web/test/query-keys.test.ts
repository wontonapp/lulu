import { describe, expect, it } from 'vitest'

import { creditsKey, petsKey, potionsKey } from '../src/lib/query-keys'

describe('pets query keys', () => {
  it('stays under the pets prefix so a pets invalidation clears balances', () => {
    expect(petsKey[0]).toBe('pets')
    expect(potionsKey).toEqual(['pets', 'potions'])
    expect(creditsKey).toEqual(['pets', 'credits'])
  })
})
