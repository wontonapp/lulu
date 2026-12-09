// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { usePetPlayback, type PetClipEvent } from '../src/features/agents/pet-playback'
import { resolveClip } from '../src/features/agents/view'

const own = [{ name: 'idle', url: '/idle.mp4', kind: 'video' as const }]
const unlocked = [
  { transformId: 'a', clips: [{ name: 'a-wave', url: '/a.mp4', kind: 'video' as const }] },
  { transformId: 'b', clips: [{ name: 'b-dance', url: '/b.mp4', kind: 'video' as const }] },
]
const event = (seq: number, transformId: string, minPlayMs = 4000): PetClipEvent => ({ seq, name: transformId, mode: 'once', transformId, minPlayMs })

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it('finishes the current clip before taking a newer one', () => {
  const first = event(1, 'a')
  const second = event(2, 'b')
  const { result, rerender } = renderHook(({ current }) => usePetPlayback(current, own, unlocked), { initialProps: { current: first as PetClipEvent | null } })
  expect(result.current.clip?.url).toBe('/a.mp4')
  rerender({ current: second })
  expect(result.current.clip?.url).toBe('/a.mp4')
  act(() => { vi.advanceTimersByTime(2_000); result.current.ended() })
  expect(result.current.clip?.url).toBe('/a.mp4')
  act(() => { vi.advanceTimersByTime(3_000); result.current.ended() })
  expect(result.current.clip?.url).toBe('/b.mp4')
})

it('keeps a default state clip from its own library', () => {
  const { result } = renderHook(() => usePetPlayback({ seq: 3, name: 'idle', mode: 'loop' }, own, unlocked))
  expect(result.current.clip?.url).toBe('/idle.mp4')
  expect(result.current.motion).toBe(true)
})

it('replays at most twice and hands over where the second pass ends', () => {
  const first = event(1, 'a', 20_000)
  const second = event(2, 'b')
  const { result, rerender } = renderHook(({ current }) => usePetPlayback(current, own, unlocked), { initialProps: { current: first as PetClipEvent | null } })
  rerender({ current: second })
  act(() => { vi.advanceTimersByTime(5_000); result.current.ended() })
  expect(result.current.clip?.url).toBe('/a.mp4')
  act(() => { vi.advanceTimersByTime(5_000); result.current.ended() })
  expect(result.current.clip?.url).toBe('/b.mp4')
})

it('lets a replay run to its end when a newer clip arrives halfway through it', () => {
  const { result, rerender } = renderHook(({ current }) => usePetPlayback(current, own, unlocked), { initialProps: { current: event(1, 'a') as PetClipEvent | null } })
  // A three-second clip under a four-second minimum starts over.
  act(() => { vi.advanceTimersByTime(3_000); result.current.ended() })
  const replay = result.current.token
  act(() => { vi.advanceTimersByTime(1_500) })
  rerender({ current: event(2, 'b') })
  expect(result.current.clip?.url).toBe('/a.mp4')
  expect(result.current.token).toBe(replay)
  act(() => { vi.advanceTimersByTime(1_500); result.current.ended() })
  expect(result.current.clip?.url).toBe('/b.mp4')
})

it('does not cut a pass that is still running when the time cap passes', () => {
  const { result, rerender } = renderHook(({ current }) => usePetPlayback(current, own, unlocked), { initialProps: { current: event(1, 'a', 20_000) as PetClipEvent | null } })
  rerender({ current: event(2, 'b') })
  act(() => { vi.advanceTimersByTime(7_000); result.current.ended() })
  act(() => { vi.advanceTimersByTime(5_500) })
  expect(result.current.clip?.url).toBe('/a.mp4')
  act(() => { vi.advanceTimersByTime(1_500); result.current.ended() })
  expect(result.current.clip?.url).toBe('/b.mp4')
})

it('moves on from a clip that never reports its end', () => {
  const { result, rerender } = renderHook(({ current }) => usePetPlayback(current, own, unlocked), { initialProps: { current: event(1, 'a') as PetClipEvent | null } })
  rerender({ current: event(2, 'b') })
  act(() => { vi.advanceTimersByTime(13_000) })
  expect(result.current.clip?.url).toBe('/b.mp4')
})

it('skips pending clips and waits for the pet library before consuming an event', () => {
  const held = [{ transformId: 'a', clips: [{ name: 'a-wave', url: '/a.mp4', kind: 'video' as const, pending: true }, { name: 'a-later', url: '/later.mp4', kind: 'video' as const }] }]
  const first = event(1, 'a')
  const { result, rerender } = renderHook(({ slots }) => usePetPlayback(first, own, slots), { initialProps: { slots: [] as typeof unlocked } })
  expect(result.current.clip).toBeNull()
  rerender({ slots: held })
  expect(result.current.clip?.url).toBe('/later.mp4')
})

it('resolves clips only from the library, not arbitrary root paths', () => {
  expect(resolveClip(own, '/elsewhere.mp4')).toBeNull()
  expect(resolveClip(own, 'idle.mp4')?.url).toBe('/idle.mp4')
})
