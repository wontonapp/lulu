// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react'
import { useRef } from 'react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, expect, it } from 'vitest'

import { useBubbleTarget } from '../src/features/agents/use-bubble-target'
import { forgetPlaces, useKeepPlace } from '../src/features/chat/keep-place'

// jsdom has no layout: rows are 100px tall in a 300px list, and the list's
// position is a plain number the shims below read and write.
const proto = HTMLElement.prototype
const saved = {
  rect: Element.prototype.getBoundingClientRect,
  scrollIntoView: Element.prototype.scrollIntoView,
}
const isList = (node: Element): boolean => node.hasAttribute('data-list')
const indexOf = (node: Element): number => Array.from(node.parentElement!.children).indexOf(node)

beforeEach(() => {
  Object.defineProperty(proto, 'scrollTop', { configurable: true, get(this: HTMLElement) { return (this as unknown as { __top?: number }).__top ?? 0 }, set(this: HTMLElement, value: number) { (this as unknown as { __top?: number }).__top = value } })
  Object.defineProperty(proto, 'clientHeight', { configurable: true, get(this: HTMLElement) { return isList(this) ? 300 : 0 } })
  Object.defineProperty(proto, 'scrollHeight', { configurable: true, get(this: HTMLElement) { return isList(this) ? this.children.length * 100 : 0 } })
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const list = this.closest('[data-list]') as HTMLElement | null
    const row = this.closest('[data-round]')
    const top = isList(this) ? 0 : list && row ? indexOf(row) * 100 - list.scrollTop : 0
    const height = isList(this) ? 300 : 100
    return { top, bottom: top + height, left: 0, right: 100, width: 100, height, x: 0, y: top, toJSON: () => ({}) }
  }
  Element.prototype.scrollIntoView = function (this: Element) {
    const list = this.closest('[data-list]') as HTMLElement
    list.scrollTop = indexOf(this.closest('[data-round]')!) * 100 - 100
  }
})
afterEach(() => {
  cleanup()
  forgetPlaces()
  delete (proto as unknown as Record<string, unknown>).scrollTop
  delete (proto as unknown as Record<string, unknown>).clientHeight
  delete (proto as unknown as Record<string, unknown>).scrollHeight
  Element.prototype.getBoundingClientRect = saved.rect
  Element.prototype.scrollIntoView = saved.scrollIntoView
})

function Where() {
  return <p data-testid="where">{useLocation().search}</p>
}

function List({ count }: { count: number }) {
  const viewport = useRef<HTMLDivElement>(null)
  const key = useRef(`place-${Math.random()}`)
  const place = useKeepPlace({ viewport, placeKey: key.current, rowAttr: 'data-round', tail: String(count) })
  useBubbleTarget({ viewport, ready: true, hasOlder: false, loading: false, loadOlder: () => undefined, stopFollowing: place.stopFollowing, signal: String(count) })
  return (
    <div ref={viewport} data-list data-testid="list">
      {Array.from({ length: count }, (_, i) => (
        <section key={i} data-round={`r${i}`}>
          <div data-bubble={`b${i}`}>{`card ${i}`}</div>
        </section>
      ))}
    </div>
  )
}

it('keeps the list at the card after the address is cleaned up', async () => {
  const view = render(<MemoryRouter initialEntries={['/?bubble=b3']}><List count={12} /><Where /></MemoryRouter>)
  const list = view.getByTestId('list')
  expect(list.scrollTop).toBe(900)
  await waitFor(() => expect(view.getByTestId('where').textContent).toBe(''))
  await new Promise((resolve) => setTimeout(resolve, 60))
  expect(list.scrollTop).toBe(200)
})
