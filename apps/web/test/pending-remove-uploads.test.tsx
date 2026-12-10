// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ComponentType } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ constructed: 0, listed: 0 }))
const rows = new Map<string, Record<string, unknown>>()
vi.mock('../src/lib/upload-queue', () => ({
  putUpload: async (row: Record<string, unknown>) => { rows.set(String(row.id), row) },
  getUpload: async (id: string) => rows.get(id),
  listUploads: async () => { state.listed += 1; return [...rows.values()] },
  deleteUpload: async (id: string) => { rows.delete(id) },
}))
vi.mock('../src/lib/direct', () => ({
  directUrl: async () => '/files/tus',
  directFetch: async () => new Response('{}', { status: 200 }),
}))
type Hooks = { onSuccess: () => void; onAfterResponse: (request: unknown, response: { getHeader: (name: string) => string | null }) => void }
// A file named ok* uploads at once; any other never finishes: the picture is still on its way when the sender deletes the message.
vi.mock('tus-js-client', () => ({
  Upload: class {
    url = null
    options: Hooks
    blob: Blob
    constructor(blob: Blob, options: Hooks) {
      state.constructed += 1
      this.blob = blob
      this.options = options
    }
    start(): void {
      if (!(this.blob as File).name.startsWith('ok')) return
      this.options.onAfterResponse({}, { getHeader: (name) => (name === 'x-atelier-stored-path' ? encodeURIComponent('/files/ok') : null) })
      this.options.onSuccess()
    }
    abort(): void {}
  },
}))

const arrayBuffer = Object.getOwnPropertyDescriptor(File.prototype, 'arrayBuffer')
// Upload slots and the update hold live in module state: a fresh copy of the modules per case keeps one case's hanging uploads from starving the next.
let Chat: ComponentType<{ names?: string[] }>
beforeEach(async () => {
  rows.clear()
  state.constructed = 0
  state.listed = 0
  vi.resetModules()
  const { enqueueUploads } = await import('../src/lib/upload-files')
  const { usePendingSends } = await import('../src/lib/pending-send')
  Chat = function Chat({ names = ['a.png'] }: { names?: string[] }) {
    const send = async (_text: string, files: File[], clientId: string) => {
      await enqueueUploads('u1', 't1', clientId, files)
      return { messageId: 'm1' }
    }
    const pending = usePendingSends(send, 'chat', 'u1')
    return (
      <div>
        {names.map((name) => (
          <button key={name} onClick={() => void pending.submit(name, [new File(['a'], name, { type: 'image/png' })]).catch(() => undefined)}>发 {name}</button>
        ))}
        {pending.items.map((item) => (
          <div key={item.clientId} data-id={item.clientId}>
            <span>{item.text}:{item.status}</span>
            <button onClick={() => pending.remove(item.clientId)}>删 {item.text}</button>
            <button onClick={() => pending.reconcile([{ clientId: item.clientId }])}>服务端有 {item.text}</button>
          </div>
        ))}
      </div>
    )
  }
  vi.stubGlobal('Worker', undefined)
  Object.defineProperty(File.prototype, 'arrayBuffer', { configurable: true, value: async () => new TextEncoder().encode('a').buffer })
})
afterEach(() => {
  cleanup()
  sessionStorage.clear()
  delete document.documentElement.dataset.sending
  vi.unstubAllGlobals()
  if (arrayBuffer) Object.defineProperty(File.prototype, 'arrayBuffer', arrayBuffer)
  else delete (File.prototype as { arrayBuffer?: unknown }).arrayBuffer
})

it('does not upload a deleted message when the page is opened again', async () => {
  const first = render(<Chat />)
  fireEvent.click(screen.getByText('发 a.png'))
  await waitFor(() => expect(state.constructed).toBe(1))
  expect(rows.size).toBe(1)

  fireEvent.click(screen.getByText('删 a.png'))
  await waitFor(() => expect(rows.size).toBe(0))

  first.unmount()
  const listedBefore = state.listed
  render(<Chat />)
  await waitFor(() => expect(state.listed).toBeGreaterThan(listedBefore))
  await act(async () => undefined)
  expect(state.constructed).toBe(1)
  expect(rows.size).toBe(0)
})

it('retires only the upload records of the message the server confirmed', async () => {
  render(<Chat names={['a.png', 'b.png']} />)
  fireEvent.click(screen.getByText('发 a.png'))
  fireEvent.click(screen.getByText('发 b.png'))
  await waitFor(() => expect(rows.size).toBe(2))

  fireEvent.click(screen.getByText('服务端有 a.png'))
  await waitFor(() => expect(rows.size).toBe(1))
  expect([...rows.values()][0]).toMatchObject({ name: 'b.png' })
})

it('lets a third file upload after two in-flight ones are deleted, and releases the update hold', async () => {
  render(<Chat names={['a.png', 'b.png', 'ok.png']} />)
  fireEvent.click(screen.getByText('发 a.png'))
  fireEvent.click(screen.getByText('发 b.png'))
  await waitFor(() => expect(state.constructed).toBe(2))
  fireEvent.click(screen.getByText('发 ok.png'))

  fireEvent.click(screen.getByText('删 a.png'))
  fireEvent.click(screen.getByText('删 b.png'))
  await screen.findByText('ok.png:delivered')
  await waitFor(() => expect(document.documentElement.dataset.sending).toBe(''))
})
