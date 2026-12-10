// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'

import { safeCollisionPadding } from '../src/lib/safe-area'

describe('the safe-area padding for floating layers', () => {
  it('is just the plain gap where there is no notch, and leaves nothing in the page', () => {
    expect(safeCollisionPadding()).toEqual({ top: 8, bottom: 8, left: 8, right: 8 })
    expect(document.body.children).toHaveLength(0)
  })

  it('is the same object until the window changes size, then measured again', () => {
    const first = safeCollisionPadding()
    expect(safeCollisionPadding()).toBe(first)
    window.dispatchEvent(new Event('resize'))
    const second = safeCollisionPadding()
    expect(second).not.toBe(first)
    expect(second).toEqual(first)
    expect(safeCollisionPadding()).toBe(second)
  })
})
