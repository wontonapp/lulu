import { describe, expect, it } from 'vitest'

import { tabFor } from '../src/features/shell/frame'

describe('which tab a page lights', () => {
  it('lights the lulu tab in the pet area', () => {
    for (const path of ['/pets', '/pets/shop', '/pets/mint', '/pets/activities', '/pets/bounties', '/pets/starter']) {
      expect(tabFor(path)).toBe('chat')
    }
  })

  it('keeps the plain tabs and leaves subpages bare', () => {
    expect(tabFor('/me')).toBe('me')
    expect(tabFor('/messages')).toBe('messages')
    expect(tabFor('/pets/machines/basic')).toBeNull()
  })
})
