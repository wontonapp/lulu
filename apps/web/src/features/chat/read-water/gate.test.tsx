// @vitest-environment jsdom
import { act, render } from '@testing-library/react'
import { useRef, type ReactNode } from 'react'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

import { setCacheOwner } from '@/lib/query-cache'

import { ReadWater, WaterBubble, WaterRow } from './components'

const flags = vi.hoisted(() => ({ on: false }))
vi.mock('./settings', () => ({ useWaterEnabled: () => flags.on }))

class Obs {
  static all: Obs[] = []
  readonly targets = new Set<Element>()
  constructor(readonly callback: IntersectionObserverCallback) {
    Obs.all.push(this)
  }
  observe(target: Element): void {
    this.targets.add(target)
  }
  unobserve(target: Element): void {
    this.targets.delete(target)
  }
  disconnect(): void {
    this.targets.clear()
  }
  takeRecords(): IntersectionObserverEntry[] {
    return []
  }
  emit(target: Element): void {
    this.callback([{ target, isIntersecting: true, boundingClientRect: { height: 40 } as DOMRectReadOnly, intersectionRect: { height: 40 } as DOMRectReadOnly, intersectionRatio: 1, time: 0 } as unknown as IntersectionObserverEntry], this as unknown as IntersectionObserver)
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  Obs.all = []
})

afterEach(() => {
  vi.useRealTimers()
})

beforeAll(() => {
  setCacheOwner('u1', true)
  globalThis.IntersectionObserver = Obs as unknown as typeof IntersectionObserver
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false, onchange: null })) as unknown as typeof window.matchMedia
})

function Chat({ children, onSeen = () => undefined }: { children: ReactNode; onSeen?: (seq: number) => void }) {
  const viewport = useRef<HTMLDivElement>(null)
  return (
    <div ref={viewport} data-conversation>
      <span data-unread-anchor="a" />
      <ReadWater viewport={viewport} firstUnreadSeq={5} ready maxSeq={9} resetKey="r" enabled onSeen={onSeen}>
        {children}
      </ReadWater>
    </div>
  )
}

const bubble = (container: HTMLElement) => container.querySelector('[data-tint-key="m1"]')

const emit = (node: Element): void => {
  const observer = [...Obs.all].reverse().find((item) => item.targets.has(node))
  act(() => observer!.emit(node))
}

it('confirms seen messages while the switch is off', () => {
  flags.on = false
  const seen: number[] = []
  const { container } = render(
    <Chat onSeen={(seq) => seen.push(seq)}>
      <div data-seq="6" />
    </Chat>,
  )
  emit(container.querySelector('[data-seq]')!)
  act(() => vi.advanceTimersByTime(400))
  expect(seen).toEqual([6])
})

it('leaves nothing behind when the switch goes off', () => {
  flags.on = true
  const seen: number[] = []
  const { container, rerender } = render(
    <Chat onSeen={(seq) => seen.push(seq)}>
      <WaterBubble waterKey="m1" seq={6}>你好</WaterBubble>
    </Chat>,
  )
  const node = container.querySelector('[data-read-tint]')!
  emit(node)
  act(() => vi.advanceTimersByTime(800))
  expect(node.querySelector('.bubble-water-clip')).not.toBeNull()

  flags.on = false
  rerender(
    <Chat onSeen={(seq) => seen.push(seq)}>
      <WaterBubble waterKey="m1" seq={6}>你好</WaterBubble>
    </Chat>,
  )
  expect(container.querySelector('[data-read-tint]')).toBeNull()
  expect(container.querySelector('.bubble-water-clip')).toBeNull()
  expect([...Obs.all].every((observer) => observer.targets.size === 0)).toBe(true)
})

it('waters again after an off and on round trip', () => {
  flags.on = true
  const seen: number[] = []
  const { container, rerender } = render(
    <Chat onSeen={(seq) => seen.push(seq)}>
      <WaterBubble waterKey="m1" seq={6}>你好</WaterBubble>
    </Chat>,
  )
  flags.on = false
  rerender(
    <Chat onSeen={(seq) => seen.push(seq)}>
      <WaterBubble waterKey="m1" seq={6}>你好</WaterBubble>
    </Chat>,
  )
  flags.on = true
  rerender(
    <Chat onSeen={(seq) => seen.push(seq)}>
      <WaterBubble waterKey="m1" seq={6}>你好</WaterBubble>
    </Chat>,
  )
  const node = container.querySelector('[data-read-tint]')!
  expect(node).not.toBeNull()
  emit(node)
  act(() => vi.advanceTimersByTime(800))
  act(() => node.querySelector<HTMLElement>('.water-stage')!.dispatchEvent(Object.assign(new Event('animationend', { bubbles: true }), { animationName: 'read-water-drain' })))
  expect(seen).toEqual([6])
})

it('keeps the chat plain while the switch is off and waters it when on', () => {
  flags.on = false
  const { container, rerender } = render(
    <Chat>
      <WaterBubble waterKey="m1" seq={6}>你好</WaterBubble>
    </Chat>,
  )
  expect(bubble(container)).toBeNull()

  flags.on = true
  rerender(
    <Chat>
      <WaterBubble waterKey="m1" seq={6}>你好</WaterBubble>
    </Chat>,
  )
  expect(bubble(container)).not.toBeNull()
  expect(bubble(container)?.getAttribute('data-tint-seq')).toBe('6')
})

it('keeps a card row dry while its part is still running', () => {
  flags.on = true
  const { container, rerender } = render(
    <Chat>
      <WaterRow waterKey="m2" seq={6} off><span>卡</span></WaterRow>
    </Chat>,
  )
  expect(container.querySelector('[data-tint-key]')).toBeNull()

  rerender(
    <Chat>
      <WaterRow waterKey="m2" seq={6}><span>卡</span></WaterRow>
    </Chat>,
  )
  expect(container.querySelector('[data-tint-key="m2"]')?.getAttribute('data-tint-seq')).toBe('6')
})
