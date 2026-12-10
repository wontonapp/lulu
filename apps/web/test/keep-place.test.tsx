// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/** The visible screen as features/shell/screen.ts reports it; the shell is pinned to `height` while the keyboard is up. */
const screen = vi.hoisted(() => ({
  value: { keyboard: false, height: undefined as number | undefined, top: 0 },
  listeners: new Set<() => void>(),
}))
vi.mock('../src/features/shell/screen', async () => {
  const { useSyncExternalStore } = await import('react')
  const subscribe = (notify: () => void): (() => void) => {
    screen.listeners.add(notify)
    return () => screen.listeners.delete(notify)
  }
  return { useScreen: () => useSyncExternalStore(subscribe, () => screen.value) }
})
const setScreen = (next: { keyboard: boolean; height: number | undefined }): void =>
  act(() => {
    screen.value = { ...next, top: 0 }
    for (const notify of screen.listeners) notify()
  })

import { forgetPlaces, placeToReturnTo, savePlace, useKeepPlace } from '../src/features/chat/keep-place'
import { useThreadScrollFollow } from '../src/features/chat/use-scroll-follow'

/**
 * jsdom lays nothing out, so the list's geometry is this model: every row's
 * height, the height of the box, and how far it is scrolled.
 */
const model = { heights: {} as Record<string, number>, box: 400, top: 0, shown: 0, moves: 0 }
const observers = new Set<{ run: () => void; live: boolean }>()

const idOf = (row: Element): string | null => row.getAttribute('data-row') ?? row.getAttribute('data-row-id')
const rowsOf = (list: Element): string[] => [...list.querySelectorAll('[data-row], [data-row-id]')].map((row) => idOf(row)!)
const full = (list: Element): number => rowsOf(list).reduce((sum, row) => sum + (model.heights[row] ?? 0), 0)
const clamp = (list: Element, value: number): number => Math.max(0, Math.min(value, full(list) - model.box))
const rect = (top: number, height: number): DOMRect => ({ top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) })

beforeEach(() => {
  forgetPlaces()
  Object.assign(model, { heights: {}, box: 400, top: 0, shown: 0, moves: 0 })
  screen.value = { keyboard: false, height: undefined, top: 0 }
  observers.clear()
  const isList = (node: Element): boolean => node.hasAttribute('data-list')
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get(this: HTMLElement) { return isList(this) ? full(this) : 0 } })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get(this: HTMLElement) { return isList(this) ? model.box : 0 } })
  Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
    configurable: true,
    get(this: HTMLElement) { return isList(this) ? clamp(this, model.top) : 0 },
    set(this: HTMLElement, value: number) {
      if (!isList(this)) return
      // Only a write that differs from the position the page already holds
      // moves what iOS puts on the screen, and only such a write makes a
      // browser send a scroll event.
      const next = clamp(this, value)
      if (next !== clamp(this, model.top)) {
        model.shown = next
        model.moves += 1
      }
      model.top = next
    },
  })
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const id = idOf(this)
    if (id === null) return rect(0, isList(this) ? model.box : 0)
    const list = this.closest('[data-list]')!
    const before = rowsOf(list).slice(0, rowsOf(list).indexOf(id)).reduce((sum, row) => sum + model.heights[row]!, 0)
    return rect(before - clamp(list, model.top), model.heights[id]!)
  }
  globalThis.ResizeObserver = class {
    readonly #entry: { run: () => void; live: boolean }
    constructor(run: () => void) {
      this.#entry = { run, live: true }
      observers.add(this.#entry)
    }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void { this.#entry.live = false }
  } as unknown as typeof ResizeObserver
})
const real = {
  scrollHeight: Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight')!,
  clientHeight: Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')!,
  scrollTop: Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!,
  rect: HTMLElement.prototype.getBoundingClientRect,
  observer: globalThis.ResizeObserver,
}
afterEach(() => {
  cleanup()
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>
  delete proto.scrollHeight
  delete proto.clientHeight
  delete proto.scrollTop
  HTMLElement.prototype.getBoundingClientRect = real.rect
  globalThis.ResizeObserver = real.observer
  // The descriptors live on Element; removing the overrides above uncovers them.
  expect(Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')).toEqual(real.scrollTop)
})

function List({ id, rows, tail, value }: { id: string; rows: string[]; tail: string; value?: number }) {
  const viewport = useRef<HTMLDivElement>(null)
  const place = useKeepPlace({ viewport, placeKey: id, rowAttr: 'data-row', tail, tailValue: value })
  return (
    <>
      <div ref={viewport} data-list>
        <div>{rows.map((row) => <div key={row} data-row={row}><button data-open={row} /></div>)}</div>
      </div>
      <button data-latest onClick={() => place.toLatest()} />
      <i data-new={place.hasNew ? '1' : '0'} /><i data-count={place.newCount} />
    </>
  )
}

const ROWS = ['a', 'b', 'c', 'd', 'e', 'f']
const even = (): void => { for (const row of ROWS) model.heights[row] = 200 }
const list = (): HTMLElement => document.querySelector<HTMLElement>('[data-list]')!
const fromBottom = (): number => list().scrollHeight - list().scrollTop - list().clientHeight
/**
 * Below zero is an empty band under the last line on iOS: when the box grows,
 * the page clamps its position at once but the screen keeps the old offset
 * until the next touch or a write that moves it.
 */
const shownFromBottom = (): number => list().scrollHeight - model.shown - list().clientHeight
const offsetOf = (row: string): number => document.querySelector(`[data-row="${row}"], [data-row-id="${row}"]`)!.getBoundingClientRect().top
const count = (): number => Number(document.querySelector('[data-count]')!.getAttribute('data-count'))
const hasNew = (): boolean => document.querySelector('[data-new]')!.getAttribute('data-new') === '1'
const frame = (): Promise<void> => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
/** What the browser does after a layout change: tells every live observer. */
const resized = (): void => act(() => { for (const one of observers) if (one.live) one.run() })
/** The reader drags the list. */
const drag = async (to: number): Promise<void> => {
  fireEvent.wheel(list())
  model.top = to
  fireEvent.scroll(list())
  await frame()
}
const open = (rows = ROWS, tail = 'f', value?: number) => render(<List id="chat-1" rows={rows} tail={tail} value={value} />)

it('opens on the newest line and stays on it while rows grow after the paint', () => {
  even()
  open()
  expect(fromBottom()).toBe(0)
  model.heights.b = 320
  model.heights.f = 260
  resized()
  expect(fromBottom()).toBe(0)
})

it('keeps the row being read where it is while rows above it grow', async () => {
  even()
  open()
  await drag(450)
  const before = offsetOf('c')
  model.heights.a = 380
  model.heights.b = 90
  resized()
  expect(offsetOf('c')).toBe(before)
  expect(fromBottom()).toBeGreaterThan(0)
})

it('comes back to the newest line, in the first paint, after leaving from it', () => {
  even()
  const first = open()
  first.unmount()
  model.top = 0
  open()
  expect(fromBottom()).toBe(0)
  expect(hasNew()).toBe(false)
})

it('keeps the last message where it was through ten returns, with a picture that turns up half a second late each time', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  even()
  let page = open()
  const bottom = (): number => offsetOf('f') + model.heights.f!
  const settled = bottom()
  for (let trip = 0; trip < 10; trip += 1) {
    page.unmount()
    model.top = 0
    // An attachment saved without its picture's frame: a name strip first.
    model.heights.d = 40
    page = open()
    expect(bottom()).toBe(settled)
    await act(() => vi.advanceTimersByTimeAsync(500))
    model.heights.d = 200
    resized()
    expect(bottom()).toBe(settled)
    expect(hasNew()).toBe(false)
  }
  vi.useRealTimers()
})

it('comes back to the row that was being read, in the first paint, even at other heights', async () => {
  even()
  const first = open()
  await drag(450)
  const before = offsetOf('c')
  first.unmount()
  model.top = 0
  // Coming back, the rows above are not the height they were.
  model.heights.a = 60
  open()
  expect(offsetOf('c')).toBe(before)
  expect(hasNew()).toBe(false)
  model.heights.b = 300
  resized()
  expect(offsetOf('c')).toBe(before)
})

it('waits for the rows when they arrive after the page, then returns to the place', async () => {
  even()
  const first = open()
  await drag(450)
  const before = offsetOf('c')
  first.unmount()
  model.top = 0
  const again = open([], '')
  again.rerender(<List id="chat-1" rows={ROWS} tail="f" />)
  await frame()
  expect(offsetOf('c')).toBe(before)
  expect(hasNew()).toBe(false)
})

it('opens on the newest line when the remembered row is gone', async () => {
  even()
  const first = open()
  await drag(450)
  first.unmount()
  model.top = 0
  open(['d', 'e', 'f'])
  expect(fromBottom()).toBe(0)
})

it('counts each new message and clears at the newest line', async () => {
  even()
  const app = open(ROWS, 'f', 6)
  await drag(450)
  model.heights.g = 200
  app.rerender(<List id="chat-1" rows={[...ROWS, 'g']} tail="g" value={7} />)
  expect(count()).toBe(1)
  app.rerender(<List id="chat-1" rows={[...ROWS, 'g']} tail="g2" value={7} />)
  expect(count()).toBe(1)
  model.heights.h = 200
  app.rerender(<List id="chat-1" rows={[...ROWS, 'g', 'h']} tail="h" value={9} />)
  expect(count()).toBe(3)
  await drag(2000)
  expect(count()).toBe(0)
  model.heights.i = 200
  app.rerender(<List id="chat-1" rows={[...ROWS, 'g', 'h', 'i']} tail="i" value={10} />)
  fireEvent.click(document.querySelector('[data-latest]')!)
  expect(count()).toBe(0)
})

it('counts after an empty first paint and resets on a chat switch', async () => {
  even()
  const app = open([], '', 0)
  await frame()
  app.rerender(<List id="chat-1" rows={ROWS} tail="f" value={6} />)
  await frame()
  await drag(450)
  model.heights.g = 200
  app.rerender(<List id="chat-1" rows={[...ROWS, 'g']} tail="g" value={7} />)
  expect(count()).toBe(1)
  model.heights.a = 200
  app.rerender(<List id="chat-2" rows={['x', 'y', 'z']} tail="z" value={3} />)
  await frame()
  expect(count()).toBe(0)
})

it('says there is something new only when something new came', async () => {
  even()
  const first = open()
  await drag(450)
  expect(hasNew()).toBe(false)
  // The same rows fetched again are not news.
  first.rerender(<List id="chat-1" rows={[...ROWS]} tail="f" />)
  expect(hasNew()).toBe(false)
  expect(count()).toBe(0)
  model.heights.g = 200
  first.rerender(<List id="chat-1" rows={[...ROWS, 'g']} tail="g" />)
  expect(hasNew()).toBe(true)
  fireEvent.click(document.querySelector('[data-latest]')!)
  expect(hasNew()).toBe(false)
  expect(fromBottom()).toBe(0)
})

it('says so on return when something came while the reader was away, and not otherwise', async () => {
  even()
  const first = open()
  await drag(450)
  first.unmount()
  model.heights.g = 200
  const again = open([...ROWS, 'g'], 'g')
  expect(hasNew()).toBe(true)
  again.unmount()
  open([...ROWS, 'g'], 'g')
  expect(hasNew()).toBe(false)
})

it('keeps each conversation its own place', async () => {
  even()
  const first = open()
  await drag(450)
  first.unmount()
  model.top = 0
  render(<List id="chat-2" rows={ROWS} tail="f" />)
  expect(fromBottom()).toBe(0)
})

it('stays on the newest line when the box shrinks in steps and a scroll event lands between them', () => {
  even()
  open()
  // The keyboard goes and the tab bar comes back a frame later: taller, then a
  // little shorter, with the scroll event of the first correction in between.
  model.box = 700
  resized()
  model.box = 640
  fireEvent.scroll(list())
  resized()
  expect(fromBottom()).toBe(0)
  model.box = 300
  fireEvent.scroll(list())
  resized()
  expect(fromBottom()).toBe(0)
})

it('moves the last line with the input in the same paint as the keyboard, also when a tap in the list closed it', () => {
  even()
  open()
  // Up: the shell is pinned to what can be seen and the list loses that much.
  model.box = 300
  setScreen({ keyboard: true, height: 500 })
  expect(shownFromBottom()).toBe(0)
  resized()
  // Down, from a tap on an empty part of the list.
  fireEvent.click(document.querySelector('[data-open="c"]')!)
  model.box = 640
  setScreen({ keyboard: false, height: undefined })
  expect(shownFromBottom()).toBe(0)
  resized()
  expect(shownFromBottom()).toBe(0)
})

it('puts the last line back on the input on its own after the box grows, with no touch', () => {
  even()
  model.box = 300
  open()
  // The keyboard closes from its own key, or the toolbar comes back: only the box changes.
  model.box = 640
  resized()
  expect(shownFromBottom()).toBe(0)
})

it('keeps still through renders that change nothing, so no scroll event closes an open menu', () => {
  even()
  const view = open()
  const moves = model.moves
  for (let i = 0; i < 3; i += 1) view.rerender(<List id="chat-1" rows={ROWS} tail="f" />)
  resized()
  expect(model.moves).toBe(moves)
  expect(fromBottom()).toBe(0)
})

it('keeps a reader up in history on their line while the keyboard comes and goes', async () => {
  even()
  open()
  await drag(300)
  const before = offsetOf('c')
  model.box = 300
  setScreen({ keyboard: true, height: 500 })
  resized()
  expect(offsetOf('c')).toBe(before)
  model.box = 400
  setScreen({ keyboard: false, height: undefined })
  resized()
  expect(offsetOf('c')).toBe(before)
})

it('leaves a reader who scrolled up where they are when the box changes', async () => {
  even()
  open()
  await drag(300)
  const before = offsetOf('b')
  model.box = 250
  fireEvent.scroll(list())
  resized()
  model.box = 400
  resized()
  expect(offsetOf('b')).toBe(before)
})

it('does not pull the list down when the reader opens something in the last row', async () => {
  even()
  open()
  const before = offsetOf('f')
  fireEvent.click(document.querySelector('[data-open="f"]')!)
  model.heights.f = 600
  resized()
  expect(offsetOf('f')).toBe(before)
  await frame()
  // It no longer rests on the bottom, so later growth does not move it either.
  model.heights.f = 700
  resized()
  expect(offsetOf('f')).toBe(before)
})

it('stops watching when the list goes away', () => {
  even()
  const first = open()
  expect([...observers].some((one) => one.live)).toBe(true)
  first.unmount()
  expect([...observers].some((one) => one.live)).toBe(false)
})

it('does not drag a reader back when the list renders again right after they scrolled', async () => {
  even()
  const view = open()
  await drag(450)
  // Still scrolling: the next frame has not come when a render lands (older
  // history being asked for, a reply streaming).
  fireEvent.wheel(list())
  model.top = 100
  fireEvent.scroll(list())
  view.rerender(<List id="chat-1" rows={ROWS} tail="f" />)
  expect(list().scrollTop).toBe(100)
  resized()
  expect(list().scrollTop).toBe(100)
})

it('does not take a reader a little way up back to following when the closing keyboard lands them on the last line', async () => {
  even()
  // The keyboard is up.
  model.box = 300
  const view = open()
  await drag(860)
  // It closes: the taller box leaves less to scroll, and the browser clamps the list onto its end.
  model.box = 640
  resized()
  fireEvent.scroll(list())
  model.box = 580
  resized()
  await frame()
  model.heights.g = 400
  view.rerender(<List id="chat-1" rows={[...ROWS, 'g']} tail="g" />)
  expect(fromBottom()).toBeGreaterThan(0)
  expect(hasNew()).toBe(true)
})

it('forgets the places seen longest ago once there are very many', () => {
  const spot = { following: false, row: 'a', offset: 0, tail: '' }
  for (let i = 0; i <= 200; i += 1) savePlace(`chat-${i}`, spot)
  expect(placeToReturnTo('chat-0')).toBeNull()
  expect(placeToReturnTo('chat-1')).not.toBeNull()
  // Looking at one again keeps it.
  savePlace('chat-1', spot)
  savePlace('chat-201', spot)
  expect(placeToReturnTo('chat-1')).not.toBeNull()
  expect(placeToReturnTo('chat-2')).toBeNull()
})

/** A side chat: rows carry their message id; sequence numbers repeat while a reply streams. */
function Thread({ id, rows }: { id: string; rows: string[] }) {
  const viewport = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  useThreadScrollFollow({ viewport, content, active: true, resetKey: id, forceCount: 0, contentSignal: rows.length, placeKey: id })
  return (
    <div ref={viewport} data-list>
      <div ref={content}>{rows.map((row) => <div key={row} data-row-id={row} data-seq="0" />)}</div>
    </div>
  )
}

it('brings a side chat back to the message being read, though every row has the same sequence number', async () => {
  even()
  const first = render(<Thread id="side-1" rows={ROWS} />)
  expect(fromBottom()).toBe(0)
  await drag(450)
  const before = offsetOf('c')
  first.unmount()
  model.top = 0
  render(<Thread id="side-1" rows={ROWS} />)
  expect(offsetOf('c')).toBe(before)
  // Late growth above the reader does not move the message either.
  model.heights.a = 380
  resized()
  expect(offsetOf('c')).toBe(before)
})

it('does not drag a side chat back when content arrives right after a scroll', async () => {
  even()
  const view = render(<Thread id="side-2" rows={ROWS} />)
  await drag(450)
  fireEvent.wheel(list())
  model.top = 100
  fireEvent.scroll(list())
  model.heights.g = 200
  view.rerender(<Thread id="side-2" rows={[...ROWS, 'g']} />)
  expect(list().scrollTop).toBe(100)
})

it('finds the row being read in a long list without measuring the whole list', async () => {
  const many = Array.from({ length: 300 }, (_, i) => `r${i}`)
  for (const row of many) model.heights[row] = 100
  const view = render(<List id="chat-long" rows={many} tail="r299" />)
  const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
  await drag(12_030)
  expect(offsetOf('r120')).toBe(-30)
  measure.mockClear()
  fireEvent.scroll(list())
  view.rerender(<List id="chat-long" rows={many} tail="r299" />)
  // The row in view is found by halving the list, not by walking it from the top.
  expect(measure.mock.calls.length).toBeLessThan(60)
})
