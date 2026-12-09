// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useSeenSeq } from '../src/features/chat/seen-seq'
import { setCacheOwner } from '../src/lib/query-cache'

let fire: ((entries: Array<{ target: Element; isIntersecting: boolean }>) => void) | null = null
let options: IntersectionObserverInit | undefined
beforeEach(() => {
  fire = null
  options = undefined
  setCacheOwner('u1', true)
})
afterEach(() => { cleanup(); setCacheOwner(null, true); vi.unstubAllGlobals() })
class Observer {
  constructor(callback: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void, init?: IntersectionObserverInit) {
    fire = callback
    options = init
  }
  observe(): void {}
  disconnect(): void {}
}

function Probe({ onSeen }: { onSeen: (seq: number) => void }) {
  const box = useRef<HTMLDivElement>(null)
  useSeenSeq(box, onSeen)
  return (
    <div ref={box}>
      <div data-seq="3">第三条</div>
    </div>
  )
}

it('does not confirm while the page is hidden, then flushes when it shows again', async () => {
  let state: DocumentVisibilityState = 'hidden'
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  vi.stubGlobal('IntersectionObserver', Observer)
  const seen = vi.fn()
  const { container } = render(<Probe onSeen={seen} />)
  const node = container.querySelector('[data-seq="3"]')!
  act(() => fire!([{ target: node, isIntersecting: true }]))
  await act(() => new Promise((resolve) => setTimeout(resolve, 450)))
  expect(seen).not.toHaveBeenCalled()

  state = 'visible'
  act(() => document.dispatchEvent(new Event('visibilitychange')))
  expect(seen).toHaveBeenCalledWith(3)
})

it('counts a tall message as soon as a sliver is on screen', async () => {
  vi.stubGlobal('IntersectionObserver', Observer)
  const seen = vi.fn()
  const { container } = render(<Probe onSeen={seen} />)
  expect(options?.threshold).toBe(0)
  act(() => fire!([{ target: container.querySelector('[data-seq="3"]')!, isIntersecting: true }]))
  await act(() => new Promise((resolve) => setTimeout(resolve, 400)))
  expect(seen).toHaveBeenCalledWith(3)
})

function Bare({ onSeen }: { onSeen: (seq: number) => void }) {
  const box = useRef<HTMLDivElement>(null)
  useSeenSeq(box, onSeen)
  return <div ref={box}><div id="live">正在更新</div></div>
}

it('confirms a seq raised in place on an observed node', async () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  vi.stubGlobal('IntersectionObserver', Observer)
  const seen = vi.fn()
  const { container } = render(<Bare onSeen={seen} />)
  const node = container.querySelector<HTMLElement>('#live')!
  node.dataset.seq = '2'
  act(() => fire!([{ target: node, isIntersecting: true }]))
  await act(() => new Promise((resolve) => setTimeout(resolve, 400)))
  expect(seen).toHaveBeenLastCalledWith(2)
  node.dataset.seq = '3'
  await act(() => new Promise((resolve) => setTimeout(resolve, 400)))
  expect(seen).toHaveBeenLastCalledWith(3)
})

it('drops a removed node even if its data-seq changes later', async () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  vi.stubGlobal('IntersectionObserver', Observer)
  const seen = vi.fn()
  const { container } = render(<Bare onSeen={seen} />)
  const node = container.querySelector<HTMLElement>('#live')!
  node.dataset.seq = '2'
  act(() => fire!([{ target: node, isIntersecting: true }]))
  node.remove()
  node.dataset.seq = '9'
  await act(() => new Promise((resolve) => setTimeout(resolve, 450)))
  expect(seen.mock.calls.flat()).not.toContain(9)
})

it('waits for a changed visible node while the tab is hidden', async () => {
  let state: DocumentVisibilityState = 'visible'
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  vi.stubGlobal('IntersectionObserver', Observer)
  const seen = vi.fn()
  const { container } = render(<Bare onSeen={seen} />)
  const node = container.querySelector<HTMLElement>('#live')!
  node.dataset.seq = '2'
  act(() => fire!([{ target: node, isIntersecting: true }]))
  await act(() => new Promise((resolve) => setTimeout(resolve, 400)))
  state = 'hidden'
  node.dataset.seq = '3'
  await act(() => new Promise((resolve) => setTimeout(resolve, 450)))
  expect(seen).toHaveBeenLastCalledWith(2)
})

it('restarts the quiet window when another message enters', async () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  vi.stubGlobal('IntersectionObserver', Observer)
  const seen = vi.fn()
  const { container } = render(<Bare onSeen={seen} />)
  const first = container.querySelector<HTMLElement>('#live')!
  first.dataset.seq = '2'
  act(() => fire!([{ target: first, isIntersecting: true }]))
  await act(() => new Promise((resolve) => setTimeout(resolve, 300)))
  const second = document.createElement('div')
  second.dataset.seq = '4'
  container.firstElementChild!.append(second)
  act(() => fire!([{ target: second, isIntersecting: true }]))
  await act(() => new Promise((resolve) => setTimeout(resolve, 80)))
  expect(seen).not.toHaveBeenCalled()
  await act(() => new Promise((resolve) => setTimeout(resolve, 300)))
  expect(seen).toHaveBeenLastCalledWith(4)
})

it('flushes the first screen once the restored cache is verified', async () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  vi.stubGlobal('IntersectionObserver', Observer)
  setCacheOwner('u1', false)
  const seen = vi.fn()
  const { container } = render(<Probe onSeen={seen} />)
  await act(() => new Promise((resolve) => setTimeout(resolve, 400)))
  expect(seen).not.toHaveBeenCalled()
  await act(async () => { setCacheOwner('u1', true) })
  await waitFor(() => expect(fire).not.toBeNull())
  act(() => fire!([{ target: container.querySelector('[data-seq="3"]')!, isIntersecting: true }]))
  await act(() => new Promise((resolve) => setTimeout(resolve, 400)))
  expect(seen).toHaveBeenCalledWith(3)
})
