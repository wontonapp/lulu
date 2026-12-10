// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, useInfiniteQuery } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { useRef } from 'react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { historySettled, useBubbleTarget } from '../src/features/agents/use-bubble-target'

// The hook wired to a real query the way the main chat wires it: what the
// query reports in each state decides whether the link may give up.
interface Page {
  ids: string[]
  nextBefore: number | null
}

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

function Chat({ queryFn }: { queryFn: (before: number | undefined) => Promise<Page> }) {
  const viewport = useRef<HTMLDivElement>(null)
  const history = useInfiniteQuery({
    queryKey: ['round-history', 't1'],
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) => queryFn(pageParam),
    getNextPageParam: (last: Page) => last.nextBefore ?? undefined,
  })
  const ids = history.data?.pages.flatMap((page) => page.ids) ?? []
  useBubbleTarget({
    viewport,
    ready: historySettled(history),
    failed: history.isFetchNextPageError,
    hasOlder: Boolean(history.hasNextPage),
    loading: history.isFetchingNextPage,
    loadOlder: () => void history.fetchNextPage(),
    stopFollowing: () => undefined,
    signal: ids.join(),
  })
  return (
    <div ref={viewport}>
      {ids.map((id) => (
        <div key={id} data-bubble={id}>{`card ${id}`}</div>
      ))}
    </div>
  )
}

function Where() {
  return <p data-testid="where">{useLocation().search}</p>
}

const show = (client: QueryClient, queryFn: (before: number | undefined) => Promise<Page>) =>
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/?bubble=b2']}>
        <Chat queryFn={queryFn} />
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  )

it('keeps the link while a cached page refreshes, then lands on the card the refresh brings', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(['round-history', 't1'], { pages: [{ ids: ['b1'], nextBefore: null }], pageParams: [undefined] })
  const fresh = Promise.withResolvers<Page>()
  show(client, () => fresh.promise)
  await new Promise((resolve) => setTimeout(resolve, 60))
  expect(screen.getByTestId('where').textContent).toBe('?bubble=b2')
  fresh.resolve({ ids: ['b1', 'b2'], nextBefore: null })
  await waitFor(() => expect(scrolled).toHaveBeenCalledWith('b2'))
  await waitFor(() => expect(screen.getByTestId('where').textContent).toBe(''))
})

it('asks for an older page once, and drops the link when that page fails', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const older = vi.fn()
  show(client, async (before) => {
    if (before === undefined) return { ids: ['x0'], nextBefore: 1 }
    older()
    throw new Error('500')
  })
  await waitFor(() => expect(screen.getByTestId('where').textContent).toBe(''))
  expect(older).toHaveBeenCalledTimes(1)
  expect(scrolled).not.toHaveBeenCalled()
})
