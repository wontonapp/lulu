// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { MintEntry } from '../src/features/pets/mint-entry'
import { setMotionEnabled } from '../src/lib/motion'

import { forgetMotionChoice, systemMotion } from './motion-system'

const sys = systemMotion()

beforeEach(() => {
  sys.set(false)
  forgetMotionChoice()
  window.matchMedia = ((query: string) => (query.includes('prefers-reduced-motion') ? sys.list : { matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia
})

afterEach(cleanup)

const autoplaying = (tile: HTMLElement): HTMLVideoElement[] => [...tile.querySelectorAll('video')].filter((video) => video.autoplay)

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

it('autoplays the clip silently on a loop without hover', () => {
  render(<MintEntry kind="character" picked={false} onPick={() => undefined} />)
  const video = screen.getByRole('button').querySelector('video')!
  expect(video.autoplay).toBe(true)
  expect(video.loop).toBe(true)
  expect(video.muted).toBe(true)
  expect(video.getAttribute('playsinline')).not.toBeNull()
})

it('still picks after the clip fails', () => {
  const pick = vi.fn()
  render(<MintEntry kind="character" picked={false} onPick={pick} />)
  const tile = screen.getByRole('button')
  fireEvent.load(tile.querySelector('img')!)
  fireEvent.error(tile.querySelector('video')!)
  fireEvent.click(tile)
  expect(pick).toHaveBeenCalledTimes(1)
})

it('shows no autoplaying clip when motion is off, and still picks', () => {
  setMotionEnabled(false)
  const pick = vi.fn()
  render(<MintEntry kind="character" picked={false} onPick={pick} />)
  const tile = screen.getByRole('button')
  expect(autoplaying(tile)).toEqual([])
  fireEvent.click(tile)
  expect(pick).toHaveBeenCalledTimes(1)
})

it('follows the system reduce-motion setting when the user never chose', () => {
  sys.set(true)
  render(<MintEntry kind="transform" picked={false} onPick={() => undefined} />)
  expect(autoplaying(screen.getByRole('button'))).toEqual([])
})

it('drops a playing clip when motion is turned off while the page is open', () => {
  const pick = vi.fn()
  render(<MintEntry kind="character" picked={false} onPick={pick} />)
  const tile = screen.getByRole('button')
  fireEvent.playing(tile.querySelector('video')!)
  expect(autoplaying(tile)).toHaveLength(1)
  act(() => setMotionEnabled(false))
  expect(autoplaying(tile)).toEqual([])
  fireEvent.click(tile)
  expect(pick).toHaveBeenCalledTimes(1)
})

it('leaves no black block with motion off and no cover', () => {
  setMotionEnabled(false)
  render(<MintEntry kind="transform" picked={false} onPick={() => undefined} />)
  const tile = screen.getByRole('button')
  fireEvent.error(tile.querySelector('img')!)
  expect(tile.querySelector('svg')).not.toBeNull()
})

it('plays again once motion is turned back on', () => {
  setMotionEnabled(false)
  render(<MintEntry kind="character" picked={false} onPick={() => undefined} />)
  act(() => setMotionEnabled(true))
  expect(autoplaying(screen.getByRole('button'))).toHaveLength(1)
})
