// @vitest-environment jsdom
import { act, render, renderHook } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useReadTint, useReadTintBoundary } from '@/features/chat/read-water/use-read-water'
import { setMotionEnabled } from '@/lib/motion'
import { forgetMotionChoice, systemMotion } from '../../../../test/motion-system'

const UNKNOWN = Number.MAX_SAFE_INTEGER
const HEIGHT = 46

type HarnessProps = {
  boundary: number
  reset: string
  onSeen: (seq: number) => void
  seqs: [key: string, seq: number][]
  enabled?: boolean
  firstUnread?: number | null
  anchor?: boolean
}

function Harness({ boundary, reset, onSeen, seqs, enabled = true, firstUnread = 5, anchor = true }: HarnessProps) {
  const viewport = useRef<HTMLDivElement>(null)
  useReadTint(viewport, boundary, firstUnread, onSeen, enabled, reset)
  return (
    <div ref={viewport} data-conversation>
      {anchor && <span data-unread-anchor="a" />}
      {seqs.map(([key, seq]) => (
        <div key={key} data-tint-key={key} data-tint-seq={seq} data-tint-hue="lulu" />
      ))}
    </div>
  )
}

class FakeObserver {
  static all: FakeObserver[] = []
  readonly targets = new Set<Element>()
  constructor(readonly callback: IntersectionObserverCallback) {
    FakeObserver.all.push(this)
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
  emit(target: Element, onScreen: boolean): void {
    const box = { top: 0, bottom: HEIGHT, left: 0, right: 300, width: 300, height: HEIGHT, x: 0, y: 0, toJSON: () => ({}) } as DOMRectReadOnly
    const entry = {
      target,
      isIntersecting: onScreen,
      boundingClientRect: box,
      intersectionRect: { ...box, height: onScreen ? HEIGHT : 0 },
      intersectionRatio: onScreen ? 1 : 0,
      time: 0,
    } as unknown as IntersectionObserverEntry
    this.callback([entry], this as unknown as IntersectionObserver)
  }
}

const io = (): FakeObserver => FakeObserver.all.at(-1)!

const flush = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

const animationEnd = (target: Element, animationName: string): Event => {
  const event = new Event('animationend', { bubbles: true })
  Object.defineProperty(event, 'animationName', { value: animationName })
  return event
}

let visibility: DocumentVisibilityState
const heights = new Map<string, number>()
const sys = systemMotion()

beforeEach(() => {
  vi.useFakeTimers()
  FakeObserver.all = []
  globalThis.IntersectionObserver = FakeObserver as unknown as typeof IntersectionObserver
  visibility = 'visible'
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  sys.set(false)
  forgetMotionChoice()
  window.matchMedia = ((query: string) => query.includes('reduce') ? sys.list : ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  globalThis.DOMMatrixReadOnly = class {
    readonly m42 = 0
    constructor(_: string) {}
  } as unknown as typeof DOMMatrixReadOnly
  heights.clear()
  const rect = (height: number) => ({ top: 0, bottom: height, left: 0, right: 300, width: 300, height, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return rect(heights.get(this.dataset.tintKey ?? '') ?? HEIGHT)
  })
  Element.prototype.getAnimations = () => []
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const bubble = (root: ParentNode, key: string): HTMLElement => {
  const node = root.querySelector<HTMLElement>(`[data-tint-key="${key}"]`)
  if (!node) throw new Error(`no bubble ${key}`)
  return node
}

const show = (node: HTMLElement): void => act(() => io().emit(node, true))
const hide = (node: HTMLElement): void => act(() => io().emit(node, false))
const drain = (node: HTMLElement): void =>
  act(() => {
    node.querySelector<HTMLElement>('.water-stage')?.dispatchEvent(animationEnd(node, 'read-water-drain'))
  })
const wait = (ms: number, step = ms): void => {
  for (let left = ms; left > 0; left -= step) act(() => vi.advanceTimersByTime(Math.min(step, left)))
}

const mount = (over: Partial<HarnessProps> = {}) => {
  const seen: number[] = []
  const props: HarnessProps = { boundary: 4, reset: 'a', onSeen: (seq) => seen.push(seq), seqs: [['k5', 5]], ...over }
  const view = render(<Harness {...props} />)
  return { seen, view }
}

describe('useReadTint', () => {
  it('observes and tints a bubble added after the boundary settled', async () => {
    const { view } = mount()
    await flush()
    expect(bubble(view.container, 'k5').getAttribute('data-read-tint')).toBe('lulu')
    expect(io().targets.has(bubble(view.container, 'k5'))).toBe(true)

    const later = document.createElement('div')
    later.dataset.tintKey = 'k6'
    later.dataset.tintSeq = '6'
    later.dataset.tintHue = 'lulu'
    await act(async () => {
      view.container.querySelector('[data-conversation]')?.appendChild(later)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(later.getAttribute('data-read-tint')).toBe('lulu')
    expect(io().targets.has(later)).toBe(true)

    show(later)
    wait(800)
    expect(later.hasAttribute('data-read-tint-draining')).toBe(true)
  })

  it('only reports out of a contiguous run of emptied bubbles', async () => {
    const { seen, view } = mount({ seqs: [['k5', 5], ['k6', 6]] })
    await flush()
    show(bubble(view.container, 'k5'))
    show(bubble(view.container, 'k6'))
    wait(800)
    drain(bubble(view.container, 'k6'))
    expect(seen).toEqual([])
    drain(bubble(view.container, 'k5'))
    expect(seen).toEqual([6])
  })

  it('waits for every bubble of a seq before confirming it', async () => {
    const { seen, view } = mount({ seqs: [['k5a', 5], ['k5b', 5]] })
    await flush()
    show(bubble(view.container, 'k5a'))
    show(bubble(view.container, 'k5b'))
    wait(800)
    drain(bubble(view.container, 'k5a'))
    expect(seen).toEqual([])
    drain(bubble(view.container, 'k5b'))
    expect(seen).toEqual([5])
  })

  it('does not start while the tab is hidden, and starts once it is shown', async () => {
    visibility = 'hidden'
    const { view } = mount()
    await flush()
    const node = bubble(view.container, 'k5')
    show(node)
    wait(5_000)
    expect(node.hasAttribute('data-read-tint-draining')).toBe(false)
    hide(node)
    expect(node.hasAttribute('data-read-tint')).toBe(true)
    visibility = 'visible'
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    wait(800)
    expect(node.hasAttribute('data-read-tint-draining')).toBe(false)

    // Back in view: now it is seen and may start.
    show(node)
    wait(800)
    expect(node.hasAttribute('data-read-tint-draining')).toBe(true)
  })

  it('finishes at once when a seen bubble leaves the screen', async () => {
    const { seen, view } = mount()
    await flush()
    const node = bubble(view.container, 'k5')
    show(node)
    wait(800)
    expect(node.hasAttribute('data-read-tint-draining')).toBe(true)

    hide(node)
    expect(node.hasAttribute('data-read-tint')).toBe(false)
    expect(node.querySelector('.bubble-water-clip')).toBeNull()
    expect(seen).toEqual([5])
  })

  it('finishes a bubble that leaves before the dwell ends', async () => {
    const { seen, view } = mount()
    await flush()
    const node = bubble(view.container, 'k5')
    show(node)
    wait(200)
    hide(node)
    expect(node.hasAttribute('data-read-tint')).toBe(false)
    wait(2_000)
    expect(node.hasAttribute('data-read-tint-draining')).toBe(false)
    expect(seen).toEqual([5])
  })

  it('leaves a bubble alone until it has been on screen', async () => {
    const { seen, view } = mount()
    await flush()
    const node = bubble(view.container, 'k5')
    wait(5_000)
    expect(node.getAttribute('data-read-tint')).toBe('lulu')
    expect(node.hasAttribute('data-read-tint-draining')).toBe(false)
    hide(node)
    expect(node.getAttribute('data-read-tint')).toBe('lulu')
    expect(seen).toEqual([])
  })

  it('fades without water under reduced motion, and a leave ends the fade', async () => {
    sys.set(true)
    const { seen, view } = mount()
    await flush()
    const node = bubble(view.container, 'k5')
    show(node)
    wait(800)
    expect(node.hasAttribute('data-read-tint-draining')).toBe(false)
    expect(node.hasAttribute('data-read-tint-fading')).toBe(true)
    expect(node.querySelector('.bubble-water-clip')).toBeNull()

    wait(1_000)
    expect(node.hasAttribute('data-read-tint')).toBe(true)
    hide(node)
    expect(node.hasAttribute('data-read-tint')).toBe(false)
    expect(seen).toEqual([5])
  })

  it('fades without water when the in-app motion switch is off, though the system allows motion', async () => {
    setMotionEnabled(false)
    const { seen, view } = mount()
    await flush()
    const node = bubble(view.container, 'k5')
    show(node)
    wait(800)
    expect(node.hasAttribute('data-read-tint-draining')).toBe(false)
    expect(node.hasAttribute('data-read-tint-fading')).toBe(true)
    expect(node.querySelector('.bubble-water-clip')).toBeNull()
    wait(1_000)
    hide(node)
    expect(seen).toEqual([5])
  })

  it('keeps the water when the switch is on even if the system asks for reduced motion', async () => {
    sys.set(true)
    setMotionEnabled(true)
    const { view } = mount()
    await flush()
    const node = bubble(view.container, 'k5')
    show(node)
    wait(800)
    expect(node.hasAttribute('data-read-tint-fading')).toBe(false)
    expect(node.hasAttribute('data-read-tint-draining')).toBe(true)
  })

  it('reads the switch when a bubble starts, not when the chat opened', async () => {
    const { view } = mount()
    await flush()
    setMotionEnabled(false)
    const node = bubble(view.container, 'k5')
    show(node)
    wait(800)
    expect(node.hasAttribute('data-read-tint-fading')).toBe(true)
    expect(node.hasAttribute('data-read-tint-draining')).toBe(false)
  })

  it('confirms new messages in a chat that opened with nothing unread', async () => {
    const { seen, view } = mount({ anchor: false, firstUnread: null })
    await flush()
    const node = bubble(view.container, 'k5')
    show(node)
    wait(800)
    drain(node)
    expect(seen).toEqual([5])
  })

  it('holds the bubbles while the page is away and resumes them after', async () => {
    const { seen, view } = mount()
    await flush()
    const node = bubble(view.container, 'k5')
    show(node)
    wait(800)
    expect(node.hasAttribute('data-read-tint-draining')).toBe(true)

    visibility = 'hidden'
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(node.hasAttribute('data-read-tint-paused')).toBe(true)
    wait(60_000)
    expect(node.hasAttribute('data-read-tint')).toBe(true)

    visibility = 'visible'
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(node.hasAttribute('data-read-tint-paused')).toBe(false)
    wait(5_000)
    expect(node.hasAttribute('data-read-tint')).toBe(false)
    expect(seen).toEqual([5])
  })

  it('restarts the dwell when the page comes back inside it', async () => {
    const { seen, view } = mount()
    await flush()
    const node = bubble(view.container, 'k5')
    show(node)
    wait(200)

    visibility = 'hidden'
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    visibility = 'visible'
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })

    // Past the original deadline, before the fresh one.
    wait(650)
    expect(node.hasAttribute('data-read-tint-draining')).toBe(false)
    wait(250)
    expect(node.hasAttribute('data-read-tint-draining')).toBe(true)
    drain(node)
    expect(node.hasAttribute('data-read-tint')).toBe(false)
    expect(seen).toEqual([5])
  })

  it('lets a tall bubble fall longer than a short one', async () => {
    heights.set('k5', 46)
    heights.set('k6', 300)
    const { seen, view } = mount({ seqs: [['k5', 5], ['k6', 6]] })
    await flush()
    const short = bubble(view.container, 'k5')
    const tall = bubble(view.container, 'k6')
    show(short)
    show(tall)
    wait(800)
    wait(6_000, 500)
    expect(short.hasAttribute('data-read-tint')).toBe(false)
    expect(tall.hasAttribute('data-read-tint')).toBe(true)
    expect(seen).toEqual([5])
  })

  it('re-arms bubbles under the same key in another chat', async () => {
    const { seen, view } = mount()
    await flush()
    const node = bubble(view.container, 'k5')
    show(node)
    wait(800)
    drain(node)
    expect(seen).toEqual([5])

    view.rerender(<Harness boundary={4} reset="b" onSeen={(seq) => seen.push(seq)} seqs={[['k5', 5]]} />)
    await flush()
    expect(bubble(view.container, 'k5').getAttribute('data-read-tint')).toBe('lulu')
  })
})

describe('useReadTintBoundary', () => {
  it('waits for the first page and follows the lowest unread seq', () => {
    const { result, rerender } = renderHook(
      (props: { first: number | null | undefined; max: number; ready: boolean; key: string }) =>
        useReadTintBoundary(props.first, props.max, props.ready, props.key),
      { initialProps: { first: undefined as number | null | undefined, max: 0, ready: false, key: 'a' } },
    )
    expect(result.current).toBe(UNKNOWN)

    rerender({ first: null, max: 0, ready: true, key: 'a' })
    expect(result.current).toBe(0)

    rerender({ first: 5, max: 9, ready: true, key: 'a' })
    expect(result.current).toBe(4)

    rerender({ first: 5, max: 9, ready: true, key: 'b' })
    expect(result.current).toBe(4)

    rerender({ first: null, max: 9, ready: true, key: 'b' })
    expect(result.current).toBe(4)
  })
})
