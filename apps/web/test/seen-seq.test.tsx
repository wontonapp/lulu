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

it('observes only the rows that arrive, not the whole list again', async () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  const observed: Element[] = []
  vi.stubGlobal('IntersectionObserver', class {
    observe(target: Element): void { observed.push(target) }
    disconnect(): void {}
  })
  const { container } = render(<Bare onSeen={vi.fn()} />)
  const box = container.firstElementChild as HTMLElement
  const row = (seq: number): HTMLElement => {
    const node = document.createElement('div')
    node.dataset.seq = String(seq)
    return node
  }
  act(() => box.append(row(1), row(2), row(3)))
  await act(() => Promise.resolve())
  expect(observed).toHaveLength(3)
  // A streaming reply grows text inside a row; a new message arrives with its own row.
  const fresh = row(4)
  act(() => {
    box.children[2]!.append(document.createTextNode('更多文字'))
    box.append(fresh)
  })
  await act(() => Promise.resolve())
  expect(observed).toHaveLength(4)
  expect(observed[3]).toBe(fresh)
})

it('observes a row that gets its data-seq later and a row that arrives inside a wrapper', async () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  const observed: Element[] = []
  vi.stubGlobal('IntersectionObserver', class {
    observe(target: Element): void { observed.push(target) }
    disconnect(): void {}
  })
  const { container } = render(<Bare onSeen={vi.fn()} />)
  const box = container.firstElementChild as HTMLElement
  const plain = box.firstElementChild as HTMLElement
  plain.dataset.seq = '5'
  await act(() => Promise.resolve())
  expect(observed).toContain(plain)
  const wrapper = document.createElement('section')
  const inner = document.createElement('div')
  inner.dataset.seq = '6'
  wrapper.append(inner)
  act(() => box.append(wrapper))
  await act(() => Promise.resolve())
  expect(observed).toContain(inner)
})

it('ignores a row whose data-seq was taken away and a row that was gone again before the callback', async () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  const observed: Element[] = []
  vi.stubGlobal('IntersectionObserver', class {
    observe(target: Element): void { observed.push(target) }
    disconnect(): void {}
  })
  const { container } = render(<Bare onSeen={vi.fn()} />)
  const box = container.firstElementChild as HTMLElement
  const plain = box.firstElementChild as HTMLElement
  plain.dataset.seq = '5'
  await act(() => Promise.resolve())
  observed.length = 0
  const gone = document.createElement('div')
  gone.dataset.seq = '7'
  act(() => {
    plain.removeAttribute('data-seq')
    box.append(gone)
    gone.remove()
  })
  await act(() => Promise.resolve())
  expect(observed).toEqual([])
})
