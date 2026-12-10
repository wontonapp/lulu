// @vitest-environment jsdom
import { createRef } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { StarPull, type StarPullHandle } from '../src/features/pets/capsule/starpull'

afterEach(() => { cleanup(); vi.useRealTimers() })

function mount(onUnavailable = vi.fn(), ready = true) {
  const ref = createRef<StarPullHandle>()
  const ui = (canPay: boolean) => <StarPull ref={ref} onDraw={() => undefined} onKeep={() => undefined} onAction={() => undefined} onUnavailable={onUnavailable} onDone={() => undefined} owned={1} total={2} price={3} canPay={canPay} active />
  const { rerender, unmount } = render(ui(true))
  const frame = document.querySelector('iframe')!
  const send = (data: unknown) => fireEvent(window, new MessageEvent('message', { data, source: frame.contentWindow, origin: window.location.origin }))
  if (ready) send({ type: 'ready' })
  return { ref, send, onUnavailable, frame, unmount, pay: (canPay: boolean) => rerender(ui(canPay)) }
}

const prize = { name: '灰猫', line: '', portrait: null, rarity: 'common' as const, duplicate: false, owned: 1, total: 2, pet: false }

it('falls back when the frame reports an error', () => {
  const { ref, send, onUnavailable } = mount()
  ref.current!.play(prize)
  send({ type: 'error', message: 'x' })
  expect(onUnavailable).toHaveBeenCalledTimes(1)
})

it('falls back after 60 seconds without done', () => {
  vi.useFakeTimers()
  const { ref, onUnavailable } = mount()
  ref.current!.play(prize)
  vi.advanceTimersByTime(60_001)
  expect(onUnavailable).toHaveBeenCalledTimes(1)
})

it('does not fall back when done arrives', () => {
  vi.useFakeTimers()
  const { ref, send, onUnavailable } = mount()
  ref.current!.play(prize)
  send({ type: 'done' })
  vi.advanceTimersByTime(60_001)
  expect(onUnavailable).not.toHaveBeenCalled()
})

it('pushes balance changes into the page', () => {
  const { frame, pay } = mount()
  const post = vi.spyOn(frame.contentWindow!, 'postMessage')
  pay(false)
  expect(post).toHaveBeenLastCalledWith({ type: 'update', price: 3, canPay: false }, window.location.origin)
})

it('clears the watchdog on reset and unmount', () => {
  vi.useFakeTimers()
  const one = mount()
  one.ref.current!.play(prize)
  one.ref.current!.reset()
  vi.advanceTimersByTime(60_001)
  expect(one.onUnavailable).not.toHaveBeenCalled()
  one.unmount()
  const two = mount()
  two.ref.current!.play(prize)
  two.unmount()
  vi.advanceTimersByTime(60_001)
  expect(two.onUnavailable).not.toHaveBeenCalled()
})

it('queues a prize until ready and then starts the watchdog', () => {
  vi.useFakeTimers()
  const { ref, send, onUnavailable } = mount(vi.fn(), false)
  ref.current!.play(prize)
  vi.advanceTimersByTime(3_000)
  expect(onUnavailable).not.toHaveBeenCalled()
  send({ type: 'ready' })
  vi.advanceTimersByTime(60_001)
  expect(onUnavailable).toHaveBeenCalledTimes(1)
})

it('ignores messages from another origin', () => {
  const onUnavailable = vi.fn()
  const { frame } = mount(onUnavailable)
  fireEvent(window, new MessageEvent('message', { data: { type: 'error' }, source: frame.contentWindow, origin: 'https://elsewhere.test' }))
  expect(onUnavailable).not.toHaveBeenCalled()
})

it('sends the balance that changed before ready', () => {
  const { frame, pay, send } = mount(vi.fn(), false)
  const post = vi.spyOn(frame.contentWindow!, 'postMessage')
  pay(false)
  send({ type: 'ready' })
  expect(post).toHaveBeenCalledWith({ type: 'init', owned: 1, total: 2, price: 3, canPay: false }, window.location.origin)
})
