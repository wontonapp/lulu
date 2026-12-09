// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { useTaskStream } from '../src/hooks/use-task-stream'
import { dropKept } from '../src/lib/kept'
import { setCacheOwner } from '../src/lib/query-cache'

setCacheOwner('u1')

function Probe({ id, from = 0, keep }: { id: string; from?: number; keep?: boolean }) {
  const stream = useTaskStream(id, { from, ...(keep === undefined ? {} : { keep }) })
  return <div>{stream.view.turns.map((turn) => turn.user?.text ?? '').join('|')}</div>
}

let seq = 0
let streams: ReadableStreamDefaultController<Uint8Array>[] = []
function frame(id: string, text: string): void {
  seq += 1
  const event = JSON.stringify({ seq, ts: new Date().toISOString(), kind: 'message.user', payload: { taskId: id, roundId: `${id}-${seq}`, messageId: `${id}-${seq}`, text } })
  streams.at(-1)?.enqueue(new TextEncoder().encode(`id: ${seq}\ndata: ${event}\n\n`))
}
function restartFrame(): void {
  streams.at(-1)?.enqueue(new TextEncoder().encode('event: server.restarting\ndata: {"kind":"server.restarting"}\n\n'))
}
function stub(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
  if (url.includes('/events?')) {
    const id = url.split('/api/tasks/')[1]?.split('/')[0] ?? ''
    seq = Number(new URL(url, 'http://x').searchParams.get('after') ?? 0)
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        streams.push(controller)
        frame(id, `text-${id}`)
        init?.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')))
      },
    })
    return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
  }
  return Promise.resolve(new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }))
}

afterEach(() => {
  cleanup()
  dropKept()
  vi.unstubAllGlobals()
  seq = 0
  streams = []
})

it('does not carry the previous task view into the next one', async () => {
  vi.stubGlobal('fetch', vi.fn(stub))
  const view = render(<Probe id="a" />)
  await waitFor(() => expect(screen.getByText('text-a')).toBeTruthy())
  for (let index = 0; index < 4; index += 1) frame('a', `a-${index}`)
  view.rerender(<Probe id="b" />)
  expect(screen.queryByText(/text-a/)).toBeNull()
  await new Promise((r) => setTimeout(r, 200))
  await waitFor(() => expect(screen.getByText('text-b')).toBeTruthy())
  await new Promise((resolve) => setTimeout(resolve, 200))
  expect(screen.queryByText(/text-a/)).toBeNull()
})

it('keeps the connection when only the boundary moves', async () => {
  vi.stubGlobal('fetch', vi.fn(stub))
  const view = render(<Probe id="a" from={10} />)
  await waitFor(() => expect(screen.getByText('text-a')).toBeTruthy())
  const before = streams.length
  view.rerender(<Probe id="a" from={20} />)
  // The already open stream still delivers the gap the refetch skipped.
  frame('a', 'late-gap')
  await waitFor(() => expect(screen.getByText(/late-gap/)).toBeTruthy())
  expect(streams.length).toBe(before)
})

it('opens with what the stream had when its page was last on screen, and resumes after it', async () => {
  const fetched = vi.fn(stub)
  vi.stubGlobal('fetch', fetched)
  const first = render(<Probe id="kept" />)
  await waitFor(() => expect(screen.getByText('text-kept')).toBeTruthy())
  first.unmount()
  const again = render(<Probe id="kept" />)
  // Before any event of the new connection: the first paint is the one that was left.
  expect(again.container.textContent).toBe('text-kept')
  await waitFor(() => expect(fetched.mock.calls.filter(([input]) => String(input).includes('/api/tasks/kept/events')).length).toBe(2))
  expect(String(fetched.mock.calls.filter(([input]) => String(input).includes('/api/tasks/kept/events')).at(-1)![0])).toContain('after=1')
})

const asked = (fetched: ReturnType<typeof vi.fn>, id: string): string[] => fetched.mock.calls.map(([input]) => String(input)).filter((url) => url.includes(`/api/tasks/${id}/events`))

it('reads from the earlier place again when what was held began later', async () => {
  const fetched = vi.fn(stub)
  vi.stubGlobal('fetch', fetched)
  // Someone listened to this task from seq 150 on; the conversation needs it from 100.
  const tail = render(<Probe id="hole" from={150} />)
  await waitFor(() => expect(screen.getByText('text-hole')).toBeTruthy())
  tail.unmount()
  const whole = render(<Probe id="hole" from={100} />)
  await waitFor(() => expect(asked(fetched, 'hole').length).toBe(2))
  expect(asked(fetched, 'hole').at(-1)).toContain('after=99')
  await waitFor(() => expect(whole.container.textContent).toBe('text-hole'))
})

it('keeps nothing for the next visit from a reader of the tail only', async () => {
  const fetched = vi.fn(stub)
  vi.stubGlobal('fetch', fetched)
  const tail = render(<Probe id="tail" from={150} keep={false} />)
  await waitFor(() => expect(screen.getByText('text-tail')).toBeTruthy())
  tail.unmount()
  const whole = render(<Probe id="tail" from={160} />)
  expect(whole.container.textContent).toBe('')
  await waitFor(() => expect(asked(fetched, 'tail').length).toBe(2))
  expect(asked(fetched, 'tail').at(-1)).toContain('after=159')
})

it('hands nothing on after a sign-out, even from a page that was still open', async () => {
  const fetched = vi.fn(stub)
  vi.stubGlobal('fetch', fetched)
  const first = render(<Probe id="out" />)
  await waitFor(() => expect(screen.getByText('text-out')).toBeTruthy())
  // An event is waiting to be drawn when the account goes; leaving the page draws it.
  frame('out', 'last-words')
  await new Promise((resolve) => setTimeout(resolve, 5))
  dropKept()
  first.unmount()
  const next = render(<Probe id="out" />)
  expect(next.container.textContent).toBe('')
  await waitFor(() => expect(asked(fetched, 'out').length).toBe(2))
  expect(asked(fetched, 'out').at(-1)).toContain('after=0')
})

it('reopens after the server restarting frame', async () => {
  const fetched = vi.fn(stub)
  vi.stubGlobal('fetch', fetched)
  render(<Probe id="restart" />)
  await waitFor(() => expect(screen.getByText('text-restart')).toBeTruthy())
  const before = asked(fetched, 'restart').length
  restartFrame()
  await waitFor(() => expect(asked(fetched, 'restart').length).toBeGreaterThan(before), { timeout: 4_000 })
})
