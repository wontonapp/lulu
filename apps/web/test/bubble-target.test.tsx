// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StrictMode, useRef } from 'react'
import { MemoryRouter, useLocation, useSearchParams } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { historySettled, useBubbleTarget } from '../src/features/agents/use-bubble-target'

const scrolled = vi.fn()
const originalScroll = Element.prototype.scrollIntoView

beforeEach(() => {
  scrolled.mockReset()
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled(this.getAttribute('data-bubble'))
  }
})
afterEach(() => {
  cleanup()
  Element.prototype.scrollIntoView = originalScroll
})

interface Props {
  ids: string[]
  ready?: boolean
  hasOlder?: boolean
  loading?: boolean
  failed?: boolean
  loadOlder?: () => void
  stopFollowing?: () => void
}

function List({ ids, ready = true, hasOlder = false, loading = false, failed = false, loadOlder = () => undefined, stopFollowing = () => undefined }: Props) {
  const viewport = useRef<HTMLDivElement>(null)
  const location = useLocation()
  const [, setParams] = useSearchParams()
  useBubbleTarget({ viewport, ready, hasOlder, loading, failed, loadOlder, stopFollowing, signal: ids.join() })
  return (
    <>
      <div ref={viewport}>
        {ids.map((id) => (
          <div key={id} data-bubble={id}>{`card ${id}`}</div>
        ))}
      </div>
      <button onClick={() => setParams({ bubble: 'b2' })}>next</button>
      <p data-testid="where">{location.pathname + location.search}</p>
    </>
  )
}

const mount = (props: Props, at = '/?bubble=b2') => render(<MemoryRouter initialEntries={[at]}><List {...props} /></MemoryRouter>)

it('scrolls to the card the link names, marks it, and drops the parameter', async () => {
  const stop = vi.fn()
  mount({ ids: ['b1', 'b2', 'b3'], stopFollowing: stop })
  await waitFor(() => expect(scrolled).toHaveBeenCalledWith('b2'))
  expect(scrolled).toHaveBeenCalledTimes(1)
  expect(stop).toHaveBeenCalled()
  expect(screen.getByText('card b2').hasAttribute('data-located')).toBe(true)
  expect(screen.getByText('card b1').hasAttribute('data-located')).toBe(false)
  await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/'))
})

it('pulls older history until the card is there, then scrolls once', async () => {
  const loadOlder = vi.fn()
  const view = mount({ ids: ['b5'], hasOlder: true, loadOlder })
  await waitFor(() => expect(loadOlder).toHaveBeenCalled())
  expect(scrolled).not.toHaveBeenCalled()
  expect(screen.getByTestId('where').textContent).toBe('/?bubble=b2')
  view.rerender(<MemoryRouter initialEntries={['/?bubble=b2']}><List ids={['b2', 'b5']} hasOlder /></MemoryRouter>)
  await waitFor(() => expect(scrolled).toHaveBeenCalledWith('b2'))
  expect(scrolled).toHaveBeenCalledTimes(1)
})

it('stays at the newest and says nothing when the card is not in the history', async () => {
  mount({ ids: ['b5'], hasOlder: false })
  await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/'))
  expect(scrolled).not.toHaveBeenCalled()
})

it('waits for the history to arrive before giving up', async () => {
  mount({ ids: [], ready: false })
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(screen.getByTestId('where').textContent).toBe('/?bubble=b2')
})

it('leaves a page without the parameter alone', async () => {
  mount({ ids: ['b2'] }, '/')
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(scrolled).not.toHaveBeenCalled()
})

const wrap = (props: Props, show = true) => <MemoryRouter initialEntries={['/?bubble=b2']}>{show && <List {...props} />}<Where /></MemoryRouter>

function Where() {
  const location = useLocation()
  return <p data-testid="outside">{location.pathname + location.search}</p>
}

it('does nothing after the list went away before the jump landed', async () => {
  const view = render(wrap({ ids: ['b1', 'b2'] }))
  view.rerender(wrap({ ids: ['b1', 'b2'] }, false))
  await new Promise((resolve) => setTimeout(resolve, 80))
  expect(scrolled).not.toHaveBeenCalled()
  expect(screen.getByTestId('outside').textContent).toBe('/?bubble=b2')
})

it('takes the mark off the old row when the next one is located', async () => {
  mount({ ids: ['b1', 'b2'] }, '/?bubble=b1')
  await waitFor(() => expect(screen.getByText('card b1').hasAttribute('data-located')).toBe(true))
  fireEvent.click(screen.getByText('next'))
  await waitFor(() => expect(screen.getByText('card b2').hasAttribute('data-located')).toBe(true))
  expect(screen.getByText('card b1').hasAttribute('data-located')).toBe(false)
})

const rowsFor = (count: number) => Array.from({ length: count }, (_, i) => `x${i}`)

it('stops asking for older pages after a failed one', async () => {
  const loadOlder = vi.fn()
  const view = mount({ ids: ['x0'], hasOlder: true, loadOlder })
  await waitFor(() => expect(loadOlder).toHaveBeenCalledTimes(1))
  view.rerender(<MemoryRouter initialEntries={['/?bubble=b2']}><List ids={['x0']} hasOlder loading loadOlder={loadOlder} /></MemoryRouter>)
  view.rerender(<MemoryRouter initialEntries={['/?bubble=b2']}><List ids={['x0']} hasOlder failed loadOlder={loadOlder} /></MemoryRouter>)
  await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/'))
  expect(loadOlder).toHaveBeenCalledTimes(1)
})

it('stops when a page came back and the list did not change', async () => {
  const loadOlder = vi.fn()
  const view = mount({ ids: ['x0'], hasOlder: true, loadOlder })
  await waitFor(() => expect(loadOlder).toHaveBeenCalledTimes(1))
  view.rerender(<MemoryRouter initialEntries={['/?bubble=b2']}><List ids={['x0']} hasOlder loading loadOlder={loadOlder} /></MemoryRouter>)
  view.rerender(<MemoryRouter initialEntries={['/?bubble=b2']}><List ids={['x0']} hasOlder loadOlder={loadOlder} /></MemoryRouter>)
  await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/'))
  expect(loadOlder).toHaveBeenCalledTimes(1)
})

it('gives up after a bounded number of pages', async () => {
  const loadOlder = vi.fn()
  const view = mount({ ids: rowsFor(1), hasOlder: true, loadOlder })
  for (let page = 1; page <= 40; page += 1) {
    await waitFor(() => expect(loadOlder).toHaveBeenCalled())
    if (screen.getByTestId('where').textContent === '/') break
    view.rerender(<MemoryRouter initialEntries={['/?bubble=b2']}><List ids={rowsFor(page)} hasOlder loading loadOlder={loadOlder} /></MemoryRouter>)
    view.rerender(<MemoryRouter initialEntries={['/?bubble=b2']}><List ids={rowsFor(page + 1)} hasOlder loadOlder={loadOlder} /></MemoryRouter>)
  }
  await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/'))
  expect(loadOlder.mock.calls.length).toBeLessThanOrEqual(15)
  expect(loadOlder.mock.calls.length).toBeGreaterThan(1)
})

it('does not call a refresh of the newest page settled', () => {
  expect(historySettled({ isSuccess: true, isFetching: true, isFetchingNextPage: false })).toBe(false)
  expect(historySettled({ isSuccess: true, isFetching: false, isFetchingNextPage: false })).toBe(true)
  expect(historySettled({ isSuccess: true, isFetching: true, isFetchingNextPage: true })).toBe(true)
  expect(historySettled({ isSuccess: false, isFetching: true, isFetchingNextPage: false })).toBe(false)
})

it('finds the card in the newest page that arrives after an older cached one', async () => {
  const view = mount({ ids: ['b1'], ready: false })
  await new Promise((resolve) => setTimeout(resolve, 30))
  view.rerender(<MemoryRouter initialEntries={['/?bubble=b2']}><List ids={['b1', 'b2']} ready /></MemoryRouter>)
  await waitFor(() => expect(scrolled).toHaveBeenCalledWith('b2'))
})

it('survives a double-run of its effects without giving up', async () => {
  const loadOlder = vi.fn()
  render(<StrictMode><MemoryRouter initialEntries={['/?bubble=b2']}><List ids={['x0']} hasOlder loadOlder={loadOlder} /></MemoryRouter></StrictMode>)
  await new Promise((resolve) => setTimeout(resolve, 60))
  expect(screen.getByTestId('where').textContent).toBe('/?bubble=b2')
  expect(loadOlder).toHaveBeenCalledTimes(1)
})

it('tries again on a second visit to the same card after a page failed', async () => {
  const loadOlder = vi.fn()
  const at = (props: Props) => <MemoryRouter initialEntries={['/?bubble=b2']}><List loadOlder={loadOlder} {...props} /></MemoryRouter>
  const view = mount({ ids: ['x0'], hasOlder: true, loadOlder })
  await waitFor(() => expect(loadOlder).toHaveBeenCalledTimes(1))
  view.rerender(at({ ids: ['x0'], hasOlder: true, loading: true }))
  view.rerender(at({ ids: ['x0'], hasOlder: true, failed: true }))
  await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/'))
  loadOlder.mockClear()
  view.rerender(at({ ids: ['x0'], hasOlder: true }))
  fireEvent.click(screen.getByText('next'))
  await waitFor(() => expect(loadOlder).toHaveBeenCalledTimes(1))
})
