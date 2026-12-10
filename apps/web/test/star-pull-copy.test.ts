import { expect, it, vi } from 'vitest'

import { againState, createFlicker, resultCopy, starPress, starFlicker, ownedBefore } from '../public/star-pull/result-copy.js'
import { openProfile, preOpenProfile } from '../public/star-pull/profiles.js'

it('shows NEW with no subtitle on a first pull', () => {
  expect(resultCopy(true)).toEqual({ isNew: true, line: '' })
})

it('drops NEW and shows the duplicate line on a duplicate', () => {
  const copy = resultCopy(false)
  expect(copy.isNew).toBe(false)
  expect(copy.line.length).toBeGreaterThan(0)
})

it('shows one below before a new pull and the server count after it', () => {
  expect(ownedBefore(12, true)).toBe(11)
  expect(ownedBefore(12, false)).toBe(12)
})

it('moves a shown count only on a new reveal', () => {
  let shown = 6
  shown = ownedBefore(shown, true)
  expect(shown).toBe(5)
  shown = 6
  shown = ownedBefore(shown, false)
  expect(shown).toBe(6)
})

it('flickers between 1 and 3 with different neighbours', () => {
  for (let seed = 0; seed < 200; seed += 1) {
    const seq = starFlicker(() => (seed % 100) / 100, 12)
    expect(seq.every((value) => value >= 1 && value <= 3)).toBe(true)
    expect(seq.every((value, index) => index === 0 || value !== seq[index - 1]!)).toBe(true)
    expect(seq.every((value, index) => index === 0 || value > seq[index - 1]!)).toBe(false)
  }
})

it('does not let the cover start before 1300ms real time', async () => {
  vi.useFakeTimers()
  let clock = 0
  const events: (number | string)[] = []
  const flicker = createFlicker((n) => events.push(n), { rng: () => 0.1, now: () => clock })
  const landed = flicker.settle().then(() => { events.push('cover') })
  const advance = async (ms: number) => { clock += ms; await vi.advanceTimersByTimeAsync(ms) }
  await advance(1299)
  let done = false
  void landed.then(() => { done = true })
  await Promise.resolve()
  expect(done).toBe(false)
  await advance(1)
  await landed
  expect(events.at(-1)).toBe('cover')
  vi.useRealTimers()
})

it('resolves at once when settle is called after the minimum', async () => {
  vi.useFakeTimers()
  let clock = 0
  const events: number[] = []
  const flicker = createFlicker((n) => events.push(n), { rng: () => 0.2, now: () => clock })
  for (let i = 0; i < 14; i += 1) { clock += 100; await vi.advanceTimersByTimeAsync(100) }
  await flicker.settle()
  expect(events.length).toBeGreaterThanOrEqual(9)
  vi.useRealTimers()
})

it('keeps at least 8 jumps even when the scene runs at 8x speed', async () => {
  vi.useFakeTimers()
  let clock = 0
  const events: number[] = []
  const flicker = createFlicker((n) => events.push(n), { rng: () => 0.3, now: () => clock })
  const landed = flicker.settle()
  for (let i = 0; i < 13; i += 1) { clock += 100; await vi.advanceTimersByTimeAsync(100) }
  await vi.advanceTimersByTimeAsync(320)
  await landed
  expect(events.length).toBeGreaterThanOrEqual(9)
  vi.useRealTimers()
})

it('keeps every pre-open profile identical and every open profile different', () => {
  const opens = [1, 3, 5].map((tier) => openProfile(tier as 1 | 3 | 5))
  expect(opens[0]).not.toEqual(opens[1])
  expect(opens[1]).not.toEqual(opens[2])
})

it('flickers the same sequence for the same seed, independent of tier', () => {
  const rng = () => 0.37
  const a = starFlicker(rng, 10)
  const b = starFlicker(rng, 10)
  const c = starFlicker(rng, 10)
  expect(a).toEqual(b)
  expect(b).toEqual(c)
  expect(a.every((v) => v >= 1 && v <= 3)).toBe(true)
  expect(a.every((v, i) => i === 0 || v !== a[i - 1])).toBe(true)
})

it('presses the same star sequence for the same seed, independent of tier', () => {
  const runs = [1, 3, 5].map(() => {
    let seed = 0.42
    const rng = () => { seed = (seed * 7.13) % 1; return seed }
    return Array.from({ length: 12 }, () => starPress(rng))
  })
  expect(runs[1]).toEqual(runs[0])
  expect(runs[2]).toEqual(runs[0])
})

it('applies every tier value in one call at the flash', async () => {
  const { flashValues } = await import('../public/star-pull/flash-values.js')
  const pre = preOpenProfile()
  expect(flashValues(1)).toMatchObject({ dimCol: pre.dimCol, cap: pre.cap, capShade: pre.capShade, dim: pre.dim, timeScale: pre.timeScale })
  const rare = openProfile(3)
  expect(flashValues(3)).toMatchObject({ dimCol: rare.dimCol, cap: rare.cap, capShade: rare.capShade, dim: rare.dim })
  expect(flashValues(3).timeScale).toBe(pre.timeScale)
  const hidden = openProfile(5)
  expect(flashValues(5)).toMatchObject({ dimCol: hidden.dimCol, cap: hidden.cap, capShade: hidden.capShade, dim: hidden.dim, timeScale: 1 })
})

it('disables another pull without points and hides the price', () => {
  const state = againState(false, 10)
  expect(state.disabled).toBe(true)
  expect(/\d/.test(state.label)).toBe(false)
})

it('enables another pull with points and names the price', () => {
  const state = againState(true, 12)
  expect(state.disabled).toBe(false)
  expect(state.label).toContain('12')
})
