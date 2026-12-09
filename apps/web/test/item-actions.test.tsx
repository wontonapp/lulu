// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { actionClips, ItemActions } from '../src/features/pets/item-actions'
import type { MediaClip } from '../src/features/pets/types'

afterEach(cleanup)

const clip = (name: string, more: Partial<MediaClip> = {}): MediaClip => ({ name: `${name}.mp4`, url: `/m/${name}.mp4`, poster: `/m/${name}.jpg`, kind: 'video', ...more })

it('lists every action with its own name and picks the one tapped', () => {
  const pick = vi.fn()
  render(<ItemActions clips={[clip('idle', { label: '待着' }), clip('wave', { action: '挥手' }), clip('spin', { label: '转圈' })]} picked={0} onPick={pick} />)
  const tiles = screen.getAllByRole('button')
  expect(tiles.map((tile) => tile.textContent)).toEqual(['待着', '挥手', '转圈'])
  expect(tiles.map((tile) => tile.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false'])
  for (const tile of tiles) expect(tile.querySelector('img')).not.toBeNull()
  fireEvent.click(tiles[2]!)
  expect(pick).toHaveBeenCalledWith(2)
})

it('falls back to the built-in name when the name a clip carries is blank', () => {
  render(<ItemActions clips={[clip('idle', { label: '  ' }), clip('happy')]} picked={0} onPick={() => undefined} />)
  for (const tile of screen.getAllByRole('button')) expect(tile.textContent!.trim()).not.toBe('')
  expect(screen.getAllByRole('button').map((tile) => tile.textContent)).not.toContain('idle.mp4')
})

it('says there are none instead of an empty row', () => {
  const view = render(<ItemActions clips={[]} picked={0} onPick={() => undefined} />)
  expect(screen.queryAllByRole('button')).toEqual([])
  expect(view.container.textContent).not.toBe('')
})

it('does not count a still picture as an action', () => {
  expect(actionClips([clip('idle'), { name: 'portrait.png', url: '/m/portrait.png', poster: '/m/portrait.png', kind: 'image' }]).map((one) => one.name)).toEqual(['idle.mp4'])
})

it('leaves out an action still being made and one that failed', () => {
  expect(actionClips([clip('idle'), clip('working', { pending: true }), clip('signature', { failed: true })]).map((one) => one.name)).toEqual(['idle.mp4'])
})
