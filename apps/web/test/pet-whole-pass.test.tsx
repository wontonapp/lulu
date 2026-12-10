// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { AgentStage } from '../src/features/agents/avatar'
import type { AgentClip } from '../src/features/agents/model'

const work: AgentClip = { name: 'working', url: '/work.mp4', poster: '/work.jpg', kind: 'video' }
const wave: AgentClip = { name: 'wave', url: '/wave.mp4', poster: '/wave.jpg', kind: 'video' }

const video = () => document.querySelector('video')
const playing = () => video()?.getAttribute('src') ?? null
/** The element has a frame on screen: this pass is under way. */
const begin = () => fireEvent(video()!, new Event('playing'))
const finish = () => fireEvent(video()!, new Event('ended'))

function stage(props: Partial<Parameters<typeof AgentStage>[0]> & { clip: AgentClip | null }) {
  return <AgentStage portrait={null} name="三花" motion {...props} />
}

beforeEach(() => {
  HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined) as unknown as () => Promise<void>
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('lets the clip on screen run out before the next one takes over', () => {
  const ended = vi.fn()
  const { rerender } = render(stage({ clip: work, onClipEnd: ended }))
  begin()
  rerender(stage({ clip: wave, token: 1, onClipEnd: ended }))
  expect(playing()).toBe(work.url)
  finish()
  expect(playing()).toBe(wave.url)
  // The end of a clip that was only being let out is not the new clip's end.
  expect(ended).not.toHaveBeenCalled()
  begin()
  finish()
  expect(ended).toHaveBeenCalledTimes(1)
})

it('swaps at once when nothing of the old clip has shown yet', () => {
  const { rerender } = render(stage({ clip: work }))
  rerender(stage({ clip: wave, token: 1 }))
  expect(playing()).toBe(wave.url)
})

it('cuts in when the reader asked for the clip', () => {
  const { rerender } = render(stage({ clip: work }))
  begin()
  rerender(stage({ clip: wave, token: 1, now: true }))
  expect(playing()).toBe(wave.url)
})

it('keeps playing to the end of the pass after the work stops', () => {
  const { rerender } = render(stage({ clip: work }))
  begin()
  rerender(stage({ clip: work, motion: false }))
  expect(playing()).toBe(work.url)
  finish()
  expect(video()).toBeNull()
})

it('gives up on a clip that never ends', () => {
  vi.useFakeTimers()
  const { rerender } = render(stage({ clip: work }))
  begin()
  rerender(stage({ clip: wave, token: 1 }))
  act(() => { vi.advanceTimersByTime(13_000) })
  expect(playing()).toBe(wave.url)
})
