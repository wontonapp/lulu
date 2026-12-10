// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

type Hooks = {
  onSuccess: () => void
  onAfterResponse: (request: unknown, response: { getHeader: (name: string) => string | null }) => void
}

const state = vi.hoisted(() => ({
  loaded: 0,
  constructed: 0,
  failure: null as Error | null,
  gate: null as Promise<void> | null,
  /** Holds the first record write / the precheck call until the test lets go. */
  putGate: null as Promise<void> | null,
  precheckGate: null as Promise<void> | null,
  prechecking: false,
  failedPutGate: null as Promise<void> | null,
  failedPutting: false,
  puts: 0,
  hold: false,
  last: null as { options: Hooks & { onProgress: (sent: number, total: number) => void; onError: (error: Error) => void } } | null,
}))
const rows = new Map<string, Record<string, unknown>>()
const writes: Record<string, unknown>[] = []
vi.mock('../src/lib/upload-queue', () => ({
  putUpload: async (row: Record<string, unknown>) => {
    state.puts += 1
    if (state.puts === 1) await state.putGate
    if (row.state === 'failed') {
      state.failedPutting = true
      await state.failedPutGate
    }
    rows.set(String(row.id), row)
    writes.push(row)
  },
  getUpload: async (id: string) => rows.get(id),
  listUploads: async () => [...rows.values()],
  deleteUpload: async (id: string) => { rows.delete(id) },
}))
vi.mock('../src/lib/direct', () => ({
  directUrl: async () => '/files/tus',
  directFetch: async () => {
    state.prechecking = true
    await state.precheckGate
    return new Response('{}', { status: 200 })
  },
}))
// doMock + resetModules: a plain vi.mock factory would run once and be cached across tests.
const tusFactory = async () => {
  state.loaded += 1
  await state.gate
  if (state.failure) throw state.failure
  return {
    Upload: class {
      url = '/files/1'
      options: Hooks
      constructor(_blob: Blob, options: Hooks) {
        this.options = options
        state.constructed += 1
        state.last = this as never
      }
      start(): void {
        if (state.hold) return
        this.options.onAfterResponse({}, { getHeader: (name) => (name === 'x-atelier-stored-path' ? encodeURIComponent('/files/1') : null) })
        this.options.onSuccess()
      }
      abort(): void {}
    },
  }
}

const arrayBuffer = Object.getOwnPropertyDescriptor(File.prototype, 'arrayBuffer')

beforeEach(() => {
  rows.clear()
  writes.length = 0
  state.loaded = 0
  state.constructed = 0
  state.failure = null
  state.gate = null
  state.putGate = null
  state.precheckGate = null
  state.prechecking = false
  state.failedPutGate = null
  state.failedPutting = false
  state.puts = 0
  state.hold = false
  state.last = null
  vi.stubGlobal('Worker', undefined)
  Object.defineProperty(File.prototype, 'arrayBuffer', { configurable: true, value: async () => new TextEncoder().encode('a').buffer })
  vi.resetModules()
  vi.doMock('tus-js-client', tusFactory)
})

afterEach(() => {
  vi.unstubAllGlobals()
  if (arrayBuffer) Object.defineProperty(File.prototype, 'arrayBuffer', arrayBuffer)
  else delete (File.prototype as { arrayBuffer?: unknown }).arrayBuffer
})

const file = (): File => new File(['a'], 'a.txt')

it('does not load tus until the first upload, then uploads', async () => {
  const { enqueueUploads } = await import('../src/lib/upload-files')
  expect(state.loaded).toBe(0)
  const out = await enqueueUploads('u1', 't1', 'c1', [file()])
  expect(out).toEqual(['/files/1'])
  expect(state.loaded).toBe(1)
  expect(state.constructed).toBe(1)
})

it('shows the failed state when tus cannot load, and retries', async () => {
  state.failure = new Error('chunk down')
  const { enqueueUploads, run } = await import('../src/lib/upload-files')
  expect(await enqueueUploads('u1', 't1', 'c1', [file()])).toEqual([''])
  const failed = [...rows.values()][0] as never
  expect(failed).toMatchObject({ state: 'failed' })

  state.failure = null
  expect((await run(failed)).state).toBe('done')
})

it.each([
  ['Safari', 'Importing a module script failed.'],
  ['Firefox', 'error loading dynamically imported module: https://example.com/assets/tus-abc.js'],
  ['Chrome', 'Failed to fetch dynamically imported module: https://example.com/assets/tus-abc.js'],
])('files a %s chunk load failure under the usual unstable-network hint', async (_browser, message) => {
  const { classify } = await import('../src/lib/upload-files')
  const usual = classify(new Error('Failed to fetch'))
  expect(classify(new Error(message))).toBe(usual)
})

it('does not start or record an upload cancelled while tus was downloading', async () => {
  const { promise, resolve } = Promise.withResolvers<void>()
  state.gate = promise
  const { enqueueUploads, abortUploads } = await import('../src/lib/upload-files')
  const sending = enqueueUploads('u1', 't1', 'c1', [file()])
  await vi.waitFor(() => expect(state.loaded).toBe(1))
  abortUploads('c1')
  const mark = writes.length
  resolve()
  await sending
  expect(state.constructed).toBe(0)
  expect(writes.slice(mark)).toEqual([])
})

/** What a reopened page would find: the page's own reload reads the queue again. */
const reopened = (): Record<string, unknown>[] => [...rows.values()]

it('leaves no record when the upload was cancelled and removed while tus was still downloading, even though the download then fails', async () => {
  const { promise, resolve } = Promise.withResolvers<void>()
  state.gate = promise
  state.failure = new Error('Importing a module script failed.')
  const { enqueueUploads, abortUploads, cleanupUploads } = await import('../src/lib/upload-files')
  const sending = enqueueUploads('u1', 't1', 'c1', [file()])
  await vi.waitFor(() => expect(state.loaded).toBe(1))
  abortUploads('c1')
  await cleanupUploads('u1', 'c1')
  resolve()
  await sending
  expect(reopened()).toEqual([])
})

it('leaves no record when the upload was removed while the server was being asked about the file', async () => {
  const { promise, resolve } = Promise.withResolvers<void>()
  state.precheckGate = promise
  const { enqueueUploads, abortUploads, cleanupUploads } = await import('../src/lib/upload-files')
  const sending = enqueueUploads('u1', 't1', 'c1', [file()])
  await vi.waitFor(() => expect(state.prechecking).toBe(true))
  abortUploads('c1')
  await cleanupUploads('u1', 'c1')
  resolve()
  await sending
  expect(reopened()).toEqual([])
  expect(state.constructed).toBe(0)
})

it('does not start an upload removed before its first record was even written', async () => {
  const { promise, resolve } = Promise.withResolvers<void>()
  state.putGate = promise
  const { enqueueUploads, abortUploads, cleanupUploads } = await import('../src/lib/upload-files')
  const sending = enqueueUploads('u1', 't1', 'c1', [file()])
  await vi.waitFor(() => expect(state.puts).toBe(1))
  abortUploads('c1')
  await cleanupUploads('u1', 'c1')
  resolve()
  await sending
  expect(reopened()).toEqual([])
  expect(state.constructed).toBe(0)
})

it('keeps progress and errors of a removed upload out of the queue', async () => {
  state.hold = true
  const { enqueueUploads, abortUploads, cleanupUploads } = await import('../src/lib/upload-files')
  const sending = enqueueUploads('u1', 't1', 'c1', [file()])
  await vi.waitFor(() => expect(state.constructed).toBe(1))
  abortUploads('c1')
  await cleanupUploads('u1', 'c1')
  state.last!.options.onProgress(1, 2)
  state.last!.options.onError(new Error('late'))
  await sending
  expect(reopened()).toEqual([])
})

it('leaves no record when the removal lands while the failed state is still being written', async () => {
  const { promise, resolve } = Promise.withResolvers<void>()
  state.failedPutGate = promise
  state.failure = new Error('chunk down')
  const { enqueueUploads, abortUploads, cleanupUploads } = await import('../src/lib/upload-files')
  const sending = enqueueUploads('u1', 't1', 'c1', [file()])
  await vi.waitFor(() => expect(state.failedPutting).toBe(true))
  abortUploads('c1')
  await cleanupUploads('u1', 'c1')
  resolve()
  await sending
  await vi.waitFor(() => expect(reopened()).toEqual([]))
})
