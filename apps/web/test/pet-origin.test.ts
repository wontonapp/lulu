import { describe, expect, it } from 'vitest'

import { originOf } from '../src/features/pets/labels'

describe('asset origin', () => {

  it('names the latest move over the mint path', () => {
    expect(originOf({ via: 'gift', source: 'blind' })).toBe('扭蛋')
    expect(originOf({ via: 'gift', source: 'trade' })).toBe('交换')
    expect(originOf({ via: 'gift', source: 'gift' })).toBe('赠送')
    expect(originOf({ via: 'buy' })).toBe('商店购买')
    expect(originOf({ via: 'mint' })).toBe('自己设计')
  })
})
