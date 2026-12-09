// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { MintEntry } from '../src/features/pets/mint-entry'

afterEach(cleanup)

it('shows an icon and says so when the cover is not there, and still picks', () => {
  const pick = vi.fn()
  render(<MintEntry kind="transform" picked={false} onPick={pick} />)
  const tile = screen.getByRole('button')
  const named = tile.textContent!.length
  fireEvent.error(tile.querySelector('img')!)
  // No broken picture left behind; an icon and a sentence stand in its place.
  expect(tile.querySelector('img')).toBeNull()
  expect(tile.querySelector('svg')).not.toBeNull()
  expect(tile.textContent!.length).toBeGreaterThan(named)
  fireEvent.click(tile)
  expect(pick).toHaveBeenCalledTimes(1)
})

it('keeps the cover and adds nothing when it loads', () => {
  render(<MintEntry kind="character" picked onPick={() => undefined} />)
  const tile = screen.getByRole('button')
  const named = tile.textContent
  fireEvent.load(tile.querySelector('img')!)
  expect(tile.querySelector('img')).not.toBeNull()
  expect(tile.querySelector('svg')).toBeNull()
  expect(tile.textContent).toBe(named)
})

it('stays on the cover when only the clip is missing', () => {
  render(<MintEntry kind="character" picked={false} onPick={() => undefined} />)
  const tile = screen.getByRole('button')
  fireEvent.load(tile.querySelector('img')!)
  fireEvent.error(tile.querySelector('video')!)
  expect(tile.querySelector('img')).not.toBeNull()
  expect(tile.querySelector('svg')).toBeNull()
})
