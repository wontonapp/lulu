// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { Round } from '../src/features/agents/model'
import { RoundBlock } from '../src/features/agents/round'
import { statusIcon, stepIcon } from '../src/features/agents/step-icons'

const step = (id: string, kind: string, title: string, target: unknown = null) => ({ id, roundId: 'r1', ownerUserId: 'u1', seq: 0, kind, status: 'done', title, target, startedAt: '2026-12-08T01:00:00.000Z', endedAt: '2026-12-08T01:00:01.000Z', durationMs: 1000, error: null, errorCode: null, detail: null })
const STEPS = [step('s1', 'search', 'looked something up'), step('s2', 'file-write', 'wrote the report', { kind: 'file', name: 'report.md', path: 'report.md' })]

const round = (over: Partial<Round> = {}): Round => ({
  id: 'r1',
  user: null,
  status: 'done',
  bubbles: [{ kind: 'text', text: 'here is the answer' }],
  tasks: [],
  process: { steps: [], tools: [{ category: 'file' }, { category: 'file' }], durationMs: 2000, failed: false, running: false },
  ...over,
})

let calls: string[]
let reply: () => Response
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function show(one: Round) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <RoundBlock round={one} live={false} taskId="t1" />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/** The entry is the one control on the round that opens and closes something. */
const entry = () => document.querySelector('[data-round-process] > button[aria-expanded]') as HTMLButtonElement | null

beforeEach(() => {
  Element.prototype.scrollIntoView = () => undefined
  calls = []
  reply = () => json({ steps: STEPS })
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    calls.push(String(input))
    return Promise.resolve(reply())
  }))
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined })) as unknown as typeof window.matchMedia
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('keeps a round’s steps folded away and unfetched until asked, then lists them', async () => {
  show(round())
  expect(entry()!.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByText('looked something up')).toBeNull()
  expect(calls).toEqual([])

  fireEvent.click(entry()!)
  await screen.findByText('looked something up')
  expect(screen.getByText('wrote the report')).toBeTruthy()
  expect(calls).toHaveLength(1)
  expect(calls[0]).toContain('/api/tasks/t1/rounds/r1/steps')

  fireEvent.click(entry()!)
  expect(screen.queryByText('looked something up')).toBeNull()
})

it('shows what the lulu thought when the page watched the round', () => {
  show(round({ process: { steps: [{ key: 'reasoning', text: 'weighing two ways to do it', tone: 'done' }], tools: [], durationMs: 0, failed: false, running: false } }))
  fireEvent.click(entry()!)
  expect(calls).toEqual([])
  const thoughts = document.querySelector('[data-round-thoughts]') as HTMLElement
  expect(within(thoughts).queryByText('weighing two ways to do it')).toBeNull()
  fireEvent.click(within(thoughts).getByRole('button'))
  expect(within(thoughts).getByText('weighing two ways to do it')).toBeTruthy()
})

it('says the steps could not be read and reads them on retry', async () => {
  reply = () => json({ error: { code: 'internal', message: 'boom' } }, 500)
  show(round())
  fireEvent.click(entry()!)
  const failure = await waitFor(() => {
    const found = document.querySelector('[data-round-process] [data-error-state]')
    expect(found).not.toBeNull()
    return found as HTMLElement
  })
  expect(screen.queryByText('looked something up')).toBeNull()
  reply = () => json({ steps: STEPS })
  // Retry comes before the folded details.
  fireEvent.click(within(failure).getAllByRole('button')[0]!)
  await screen.findByText('looked something up')
})

it('brings what it opened into view, again once the steps have arrived', async () => {
  const seen: Element[] = []
  // Chromium answers with a promise; the page must survive that.
  Element.prototype.scrollIntoView = function (this: Element) { seen.push(this); return Promise.resolve() as never }
  const view = show(round())
  expect(seen).toEqual([])
  fireEvent.click(entry()!)
  const block = document.querySelector('[data-round-process]')!
  expect(seen.at(-1)).toBe(block)
  const before = seen.length
  await screen.findByText('looked something up')
  await waitFor(() => expect(seen.length).toBeGreaterThan(before))
  expect(seen.at(-1)).toBe(block)
  expect(() => view.unmount()).not.toThrow()
})

it('offers nothing to open on a round that used no tools', () => {
  show(round({ process: { steps: [], tools: [], durationMs: 0, failed: false, running: false } }))
  expect(entry()).toBeNull()
})

it('keeps a round that is still running to the same closed line, thoughts and all', async () => {
  const running = (tools: number): Round =>
    round({ status: 'running', bubbles: [], process: { steps: [{ key: 'reasoning', text: 'raw thinking in progress', tone: 'run' }], tools: Array.from({ length: tools }, () => ({ category: 'file' as const })), durationMs: 0, failed: false, running: true } })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const frame = (one: Round) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <RoundBlock round={one} live taskId="t1" />
      </MemoryRouter>
    </QueryClientProvider>
  )
  reply = () => json({ steps: STEPS.slice(0, 1) })
  const view = render(frame(running(1)))
  expect(entry()!.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByText('raw thinking in progress')).toBeNull()
  expect(calls).toEqual([])

  fireEvent.click(entry()!)
  await screen.findByText('looked something up')
  // Still not the thinking itself: that is one more click.
  expect(screen.queryByText('raw thinking in progress')).toBeNull()

  // Another step lands while it is open: the list catches up and stays open.
  reply = () => json({ steps: STEPS })
  view.rerender(frame(running(2)))
  await screen.findByText('wrote the report')
  expect(entry()!.getAttribute('aria-expanded')).toBe('true')
})

it('gives every kind of step its own icon, and the capsule one only when there is something to say', () => {
  const kinds = ['search', 'browse', 'file-read', 'file-write', 'code', 'image', 'video', 'connector', 'skill', 'subtask', 'ask', 'plan', 'other'] as const
  expect(new Set(kinds.map(stepIcon)).size).toBe(kinds.length)
  expect(statusIcon({ paused: false, background: false, state: 'idle' })).toBeNull()
  expect(statusIcon({ paused: false, background: false, state: 'working', stepKind: 'search' })).toBe(stepIcon('search'))
  expect(statusIcon({ paused: false, background: false, state: 'working' })).not.toBeNull()
  expect(statusIcon({ paused: false, background: false, state: 'waiting' })).not.toBeNull()
})
