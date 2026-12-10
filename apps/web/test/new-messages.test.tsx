// @vitest-environment jsdom
import { fireEvent, render, renderHook, screen } from '@testing-library/react'
import { expect, it } from 'vitest'

import { NewMessagesCapsule, useTailCount } from '../src/features/chat/capsules'

it('counts appended items and ignores prepends', () => {
  const { result, rerender } = renderHook(({ ids, away }) => useTailCount(ids, away, 'c'), { initialProps: { ids: ['a', 'b'], away: false } })
  rerender({ ids: ['x', 'a', 'b'], away: true })
  expect(result.current).toBe(0)
  rerender({ ids: ['x', 'a', 'b', 'c'], away: true })
  expect(result.current).toBe(1)
  rerender({ ids: ['x', 'a', 'b', 'c', 'd'], away: true })
  expect(result.current).toBe(2)
  rerender({ ids: ['x', 'a', 'b', 'c', 'd'], away: false })
  expect(result.current).toBe(0)
})

it('jumps to the newest line when tapped', () => {
  let jumped = 0
  render(<NewMessagesCapsule count={4} onLatest={() => { jumped += 1 }} />)
  fireEvent.click(screen.getByRole('button'))
  expect(jumped).toBe(1)
})
