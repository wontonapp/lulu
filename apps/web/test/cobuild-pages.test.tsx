// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { BrowserRouter, Route, Routes } from 'react-router'
import { Toaster } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { CobuildBuildPage } from '../src/features/cobuild/build-page'
import { CobuildCardPage } from '../src/features/cobuild/card-page'
import { CobuildLobbyPage } from '../src/features/cobuild/lobby-page'
import { CobuildProposePage } from '../src/features/cobuild/propose-page'
import { CobuildSubmissionPage } from '../src/features/cobuild/submission-page'
import { CobuildVotePage } from '../src/features/cobuild/vote-page'
import type { Card, Detail, Mine, Submission, Vote } from '../src/features/cobuild/types'

import { findBack, findLinkTo, linkTo } from './find'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const refuse = (status: number, code: string) => json({ error: { code, message: code } }, status)

const card = (id: string, over: Partial<Card> = {}): Card => ({
  id, type: 'feature', title: `card ${id}`, goal: 'goal', acceptance: 'acceptance', paths: ['src/**'], size: 'S', core: false, points: 2,
  status: 'open', likes: 0, needsVote: false, needsDep: false, proposer: 'lead', claimant: null, notes: 0, createdAt: '2026-12-09T01:00:00.000Z', ...over,
})

const submission = (over: Partial<Submission> = {}): Submission => ({
  id: 's1', cardId: 'c2', userId: 'u2', author: 'bo', pet: null, description: 'did it', status: 'check_failed', changedFiles: 2, changedLines: 30,
  previewKey: null, pageVersion: null, branch: 'sub/x', createdAt: '2026-12-09T02:00:00.000Z',
  checks: [{ step: 'scope', status: 'pass', detail: null, ms: 20 }, { step: 'test', status: 'fail', detail: 'expected 3 got 4', ms: 900 }], ...over,
})

const vote = (): Vote => ({
  id: 'v1', buildId: 'b1', kind: 'next', options: [{ id: 'o1', label: 'first', description: '' }, { id: 'o2', label: 'second', description: '' }],
  closesAt: new Date(Date.now() + 3_600_000).toISOString(), createdAt: '2026-12-09T01:00:00.000Z', status: 'open', result: null, reason: null, counts: [{ optionId: 'o1', n: 1 }], myOptionId: null,
})

/** The server: what it holds and every write it was asked for. */
const server = {
  status: 'live' as 'live' | 'closed',
  share: null as string | null,
  /** Why the server keeps a held card from going back, if it does. */
  holdBack: null as string | null,
  cards: [] as Card[],
  mine: null as Mine | null,
  vote: vote(),
  submission: submission(),
  down: 0,
  asked: [] as { path: string; body: Record<string, unknown> }[],
}

const detail = (): Detail => ({
  build: { id: 'b1', title: 'chess', brief: '', mode: 'goal', status: server.status, progress: 3, goal: 8, closesAt: null, summary: '', next: '', card: '', official: '', pageId: null, pageVersion: 0, shareToken: server.share },
  mine: server.mine,
  cards: server.cards,
  submissions: [server.submission],
  votes: [server.vote],
  reports: [],
})

async function stub(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const path = new URL(String(typeof input === 'object' && 'url' in input ? input.url : input), 'http://x').pathname
  if ((init?.method ?? 'GET') === 'GET') {
    if (server.down > 0) {
      server.down -= 1
      return refuse(502, 'upstream_error')
    }
    if (path === '/api/cobuild') return json({ builds: [{ id: 'b1', title: 'chess', summary: '', next: '', mode: 'goal', status: server.status, progress: 3, goal: 8, closesAt: null, queued: 0, working: [] }] })
    if (path === '/api/cobuild/b1') return json(detail())
    if (path === '/api/cobuild/votes/v1') return json({ vote: server.vote })
    if (path === '/api/cobuild/submissions/s1') return json({ submission: server.submission, diff: '+ line' })
    if (path.endsWith('/notes')) return json({ notes: [] })
    return refuse(404, 'not_found')
  }
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
  server.asked.push({ path, body })
  if (path.endsWith('/claim')) {
    const id = path.split('/').at(-2)!
    server.mine = { claimId: 'k1', cardId: id, sideTaskId: 't9', deadlineAt: new Date(Date.now() + 7_200_000).toISOString() }
    server.cards = server.cards.map((one) => (one.id === id ? { ...one, status: 'claimed', claimant: 'me' } : one))
    return json({ claimId: 'k1', sideTaskId: 't9' }, 201)
  }
  if (path.endsWith('/release')) {
    if (server.holdBack) return json({ error: { code: 'conflict', message: server.holdBack } }, 409)
    server.cards = server.cards.map((one) => (one.id === server.mine?.cardId ? { ...one, status: 'open', claimant: null } : one))
    server.mine = null
    return json({ released: true })
  }
  if (path.endsWith('/ballot')) {
    if (server.vote.myOptionId) return refuse(409, 'already_voted')
    server.vote = { ...server.vote, myOptionId: String(body.optionId), counts: [{ optionId: 'o1', n: 1 }, { optionId: String(body.optionId), n: 1 }] }
    return json({ voted: true })
  }
  if (path.endsWith('/cards')) return json({ card: card('new', { status: 'proposed' }) }, 201)
  if (path.endsWith('/report')) return json({ rolledBack: false })
  return json({})
}

beforeEach(() => {
  Object.assign(server, { status: 'live', share: null, holdBack: null, cards: [card('c1'), card('c2', { status: 'claimed', claimant: 'bo' })], mine: null, vote: vote(), submission: submission(), down: 0, asked: [] })
  vi.stubGlobal('fetch', vi.fn(stub))
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} })
  // A phone: the pages sit in the same frame as every page under 我的, without the computer's agent rail.
  window.matchMedia = ((query: string) => ({ matches: query.includes('max-width: 767px'), media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function mount(path: string) {
  window.history.replaceState(null, '', path)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <Routes>
          <Route path="/cobuild" element={<CobuildLobbyPage />} />
          <Route path="/cobuild/:id" element={<CobuildBuildPage />} />
          <Route path="/cobuild/:id/new" element={<CobuildProposePage />} />
          <Route path="/cobuild/:id/cards/:cardId" element={<CobuildCardPage />} />
          <Route path="/cobuild/:id/votes/:voteId" element={<CobuildVotePage />} />
          <Route path="/cobuild/:id/submissions/:submissionId" element={<CobuildSubmissionPage />} />
          <Route path="*" element={<div />} />
        </Routes>
      </BrowserRouter>
      <Toaster />
    </QueryClientProvider>,
  )
}

const find = (selector: string) => waitFor(() => {
  const node = document.querySelector<HTMLElement>(selector)
  if (!node) throw new Error(`nothing matches ${selector}`)
  return node
})
const writes = (end: string) => server.asked.filter((one) => one.path.endsWith(end))
const confirm = async (): Promise<void> => { fireEvent.click(await find('[data-confirm]')) }
const reads = () => vi.mocked(fetch).mock.calls.filter(([, init]) => (init?.method ?? 'GET') === 'GET').length

it('goes from the lobby to a build, and back up to the lobby', async () => {
  mount('/cobuild')
  fireEvent.click(await findLinkTo('/cobuild/b1'))
  await findLinkTo('/cobuild/b1/cards/c1')
  fireEvent.click(await findBack())
  await waitFor(() => expect(window.location.pathname).toBe('/cobuild'))
})

it('opens a build by its address with the lobby one step up', async () => {
  mount('/cobuild/b1')
  await findLinkTo('/cobuild/b1/cards/c1')
  fireEvent.click(await findBack())
  await waitFor(() => expect(window.location.pathname).toBe('/cobuild'))
})

it('steps up from a card, a vote or a submission opened by its address to the build it belongs to', async () => {
  for (const path of ['/cobuild/b1/cards/c1', '/cobuild/b1/votes/v1', '/cobuild/b1/submissions/s1']) {
    mount(path)
    fireEvent.click(await findBack())
    await waitFor(() => expect(window.location.pathname).toBe('/cobuild/b1'))
    cleanup()
  }
})

it('claims an open card and lands in the side chat that does it', async () => {
  mount('/cobuild/b1/cards/c1')
  fireEvent.click(await find('[data-claim]'))
  await waitFor(() => expect(window.location.pathname).toBe('/side/t9'))
  expect(writes('/cards/c1/claim')).toHaveLength(1)
})

it('offers no claim on a card someone holds, nor while the viewer holds another', async () => {
  mount('/cobuild/b1/cards/c2')
  await find('[data-like]')
  expect(document.querySelector('[data-claim]')).toBeNull()
  cleanup()
  server.mine = { claimId: 'k1', cardId: 'c2', sideTaskId: 't9', deadlineAt: new Date(Date.now() + 60_000).toISOString() }
  mount('/cobuild/b1/cards/c1')
  await find('[data-like]')
  expect(document.querySelector('[data-claim]')).toBeNull()
})

it('shows the holder the way to the work and takes the card back once confirmed', async () => {
  server.mine = { claimId: 'k1', cardId: 'c2', sideTaskId: 't9', deadlineAt: new Date(Date.now() + 60_000).toISOString() }
  mount('/cobuild/b1')
  await findLinkTo('/side/t9')
  fireEvent.click(await find('[data-release]'))
  expect(writes('/release')).toHaveLength(0)
  await confirm()
  await waitFor(() => expect(writes('/claims/k1/release')).toHaveLength(1))
  await waitFor(() => expect(linkTo('/side/t9')).toBeNull())
})

it('puts an open trial card in a group of its own right after the claimable cards, and offers no claim on it', async () => {
  server.cards = [...server.cards, card('t1', { type: 'trial' })]
  mount('/cobuild/b1')
  const trial = (await findLinkTo('/cobuild/b1/cards/t1')).closest('section')!
  const claimable = linkTo('/cobuild/b1/cards/c1')!.closest('section')!
  const taken = linkTo('/cobuild/b1/cards/c2')!.closest('section')!
  expect(trial).not.toBe(claimable)
  expect(claimable.compareDocumentPosition(trial) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(trial.compareDocumentPosition(taken) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  fireEvent.click(linkTo('/cobuild/b1/cards/t1')!)
  await find('[data-like]')
  expect(document.querySelector('[data-claim]')).toBeNull()
})

it('takes a trial card to the published work once there is one, with nothing to claim', async () => {
  server.cards = [...server.cards, card('t1', { type: 'trial' })]
  mount('/cobuild/b1/cards/t1')
  await find('[data-like]')
  expect(document.querySelector('a[href^="/v/"]')).toBeNull()
  expect(document.querySelector('[data-claim]')).toBeNull()
  cleanup()
  server.share = 'sh1'
  mount('/cobuild/b1/cards/t1')
  await findLinkTo('/v/sh1')
  expect(document.querySelector('[data-claim]')).toBeNull()
})

it('says in the server\'s words why a held card cannot go back yet', async () => {
  server.mine = { claimId: 'k1', cardId: 'c2', sideTaskId: 't9', deadlineAt: new Date(Date.now() + 60_000).toISOString() }
  server.holdBack = 'wait for the checks'
  mount('/cobuild/b1')
  fireEvent.click(await find('[data-release]'))
  await confirm()
  await waitFor(() => expect(document.body.textContent).toContain('wait for the checks'))
  await findLinkTo('/side/t9')
})

it('keeps an ended build readable without the ways to write to it', async () => {
  server.status = 'closed'
  mount('/cobuild/b1')
  await findLinkTo('/cobuild/b1/cards/c1')
  expect(linkTo('/cobuild/b1/new')).toBeNull()
  cleanup()
  mount('/cobuild/b1/cards/c1')
  const like = await find('[data-like]')
  expect((like as HTMLButtonElement).disabled).toBe(true)
  expect(document.querySelector('[data-claim]')).toBeNull()
  cleanup()
  mount('/cobuild/b1/new')
  await find('[data-error-state]')
  expect(document.querySelector('form')).toBeNull()
})

it('casts one ballot after a confirmation and then offers no second one', async () => {
  mount('/cobuild/b1')
  fireEvent.click(await findLinkTo('/cobuild/b1/votes/v1'))
  await find('[data-option="o2"] [data-cast]')
  fireEvent.click(document.querySelector<HTMLElement>('[data-option="o2"] [data-cast]')!)
  expect(writes('/ballot')).toHaveLength(0)
  await confirm()
  await waitFor(() => expect(writes('/votes/v1/ballot').map((one) => one.body)).toEqual([{ optionId: 'o2' }]))
  await waitFor(() => expect(document.querySelector('[data-cast]')).toBeNull())
  expect(document.querySelector('[data-option="o2"] [data-count]')!.textContent).toBe('1')
})

it('sends a proposed card with one path per line and returns to the build', async () => {
  mount('/cobuild/b1')
  fireEvent.click(await findLinkTo('/cobuild/b1/new'))
  fireEvent.change(await find('#card-title'), { target: { value: ' sounds ' } })
  fireEvent.change(document.querySelector('#card-goal')!, { target: { value: 'a click on each move' } })
  const send = document.querySelector<HTMLButtonElement>('button[type="submit"]')!
  expect(send.disabled).toBe(true)
  fireEvent.change(document.querySelector('#card-acceptance')!, { target: { value: 'plays once' } })
  expect(send.disabled).toBe(true)
  fireEvent.change(document.querySelector('#card-paths')!, { target: { value: ' \n  ' } })
  expect(send.disabled).toBe(true)
  fireEvent.change(document.querySelector('#card-paths')!, { target: { value: 'src/sound/**\n\n public/*.mp3 ' } })
  expect(send.disabled).toBe(false)
  fireEvent.click(send)
  await waitFor(() => expect(writes('/b1/cards')).toHaveLength(1))
  expect(writes('/b1/cards')[0]!.body).toMatchObject({ type: 'feature', title: 'sounds', size: 'S', paths: ['src/sound/**', 'public/*.mp3'] })
  await waitFor(() => expect(window.location.pathname).toBe('/cobuild/b1'))
})

it('shows why a check failed and files a report on the submission', async () => {
  mount('/cobuild/b1?tab=submissions')
  fireEvent.click(await findLinkTo('/cobuild/b1/submissions/s1'))
  const failed = await find('[data-check="fail"]')
  expect(document.querySelectorAll('[data-check="pass"]')).toHaveLength(1)
  fireEvent.click(within(failed).getByRole('button'))
  expect(failed.textContent).toContain('expected 3 got 4')
  fireEvent.click(await find('[data-report]'))
  await confirm()
  await waitFor(() => expect(writes('/submissions/s1/report')).toHaveLength(1))
})

it('says a read failed and recovers on retry', async () => {
  server.down = 1
  mount('/cobuild/b1')
  const failure = await find('[data-error-state]')
  fireEvent.click(within(failure).getAllByRole('button')[0]!)
  await findLinkTo('/cobuild/b1/cards/c1')
})

it('reads nothing on a timer while a build is live, a vote open or a check running', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  server.submission = submission({ status: 'checking' })
  const pages: [string, () => Promise<unknown>][] = [
    ['/cobuild', () => findLinkTo('/cobuild/b1')],
    ['/cobuild/b1', () => findLinkTo('/cobuild/b1/cards/c1')],
    ['/cobuild/b1/votes/v1', () => find('[data-option="o1"]')],
    ['/cobuild/b1/submissions/s1', () => find('[data-check]')],
  ]
  for (const [path, shown] of pages) {
    mount(path)
    await shown()
    const before = reads()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(reads()).toBe(before)
    cleanup()
  }
})

it('reads the build again when the reader comes back to the tab or the window', async () => {
  mount('/cobuild/b1')
  await findLinkTo('/cobuild/b1/cards/c1')
  server.cards = [...server.cards, card('c3')]
  document.dispatchEvent(new Event('visibilitychange'))
  await findLinkTo('/cobuild/b1/cards/c3')
  server.cards = [...server.cards, card('c4')]
  window.dispatchEvent(new Event('focus'))
  await findLinkTo('/cobuild/b1/cards/c4')
})

it('reads nothing more once the reader has left the 共建 pages', async () => {
  mount('/cobuild')
  await findLinkTo('/cobuild/b1')
  fireEvent.click(await findBack())
  await waitFor(() => expect(window.location.pathname).toBe('/me'))
  const before = reads()
  window.dispatchEvent(new Event('focus'))
  document.dispatchEvent(new Event('visibilitychange'))
  await new Promise((done) => setTimeout(done, 100))
  expect(reads()).toBe(before)
})
