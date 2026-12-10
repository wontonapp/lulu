// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { Bubble, DayDivider, dayOf } from '../src/features/chat/bubble'

afterEach(cleanup)

const at = new Date(2026, 11, 5, 9, 7).toISOString()

const stamp = (container: HTMLElement) => container.querySelector('[data-bubble-meta]')

describe('what a bubble says about its message', () => {
  it('shows the time of day and no delivery mark for someone else’s message', () => {
    const { container } = render(<Bubble at={at}>在吗</Bubble>)
    expect(container.querySelector('time')?.textContent).toBe('09:07')
    expect(stamp(container)?.getAttribute('data-delivery')).toBeNull()
    expect(stamp(container)?.querySelector('svg')).toBeNull()
  })

  it('marks the reader’s own message as sending, delivered or read', () => {
    const { container, rerender } = render(<Bubble delivery="sending">在吗</Bubble>)
    for (const delivery of ['sending', 'delivered', 'read'] as const) {
      rerender(<Bubble at={at} delivery={delivery}>在吗</Bubble>)
      expect(stamp(container)?.getAttribute('data-delivery')).toBe(delivery)
      expect(stamp(container)?.querySelector('svg')).not.toBeNull()
    }
  })

  it('tells two days apart and not two hours of one day', () => {
    expect(dayOf(at)).toBe(dayOf(new Date(2026, 11, 5, 23, 59).toISOString()))
    expect(dayOf(at)).not.toBe(dayOf(new Date(2026, 11, 6, 0, 1).toISOString()))
    expect(dayOf('not a date')).toBe('')
    const now = new Date().toISOString()
    const { container } = render(<DayDivider at={now} />)
    expect(container.querySelector('time')?.getAttribute('datetime')).toBe(now)
    expect(container.textContent).not.toBe('')
  })
})
