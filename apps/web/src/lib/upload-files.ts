import type { UploadOptions } from 'tus-js-client'
import { sha256 } from '@noble/hashes/sha2.js'

import { isMissingChunk } from './chunk-recovery'
import { randomId } from './random-id'
import { directFetch, directUrl } from './direct'
import { deleteUpload, getUpload, listUploads, putUpload, type UploadItem } from './upload-queue'

const CHUNK = 1024 * 1024
const LIMIT = 512 * 1024 * 1024

export type UploadChange = (item: UploadItem) => void

let worker: Worker | null = null
function uploadWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null
  if (!worker) {
    worker = new Worker(new URL('./upload-worker.ts', import.meta.url), { type: 'module' })
    worker.addEventListener('message', onWorkerMessage)
  }
  return worker
}
// Client ids whose message was deleted or taken over by the server. A stage still awaiting
// when that happens must not write its record back, or the next reload resumes the upload.
const cancelled = new Set<string>()
const running = new Map<string, Promise<UploadItem>>()
const controllers = new Map<string, Set<AbortController>>()
const jobs = new Map<string, { resolve: (value: unknown) => void; reject: (error: unknown) => void }>()

function onWorkerMessage(event: MessageEvent<{ id: string; blob?: Blob; name?: string; transform?: string; sha256?: string; error?: string }>): void {
  const job = jobs.get(event.data.id)
  if (!job) return
  jobs.delete(event.data.id)
  if (event.data.error) job.reject(new Error(event.data.error))
  else job.resolve(event.data)
}

export async function prepare(file: File): Promise<{ blob: Blob; name: string; transform: string; sha256: string }> {
  const activeWorker = uploadWorker()
  if (!activeWorker) {
    const hash = Array.from(sha256(new Uint8Array(await file.arrayBuffer())), (one) => one.toString(16).padStart(2, '0')).join('')
    return { blob: file, name: file.name, transform: 'none', sha256: hash }
  }
  const id = randomId()
  const { promise, resolve, reject } = Promise.withResolvers<{ blob: Blob; name: string; transform: string; sha256: string }>()
  jobs.set(id, { resolve: resolve as (value: unknown) => void, reject })
  activeWorker.postMessage({ id, file })
  return promise
}

let active = 0
const waiting: (() => void)[] = []
async function slot(): Promise<void> {
  if (active < 2) {
    active += 1
    return
  }
  const { promise, resolve } = Promise.withResolvers<void>()
  waiting.push(resolve)
  await promise
  active += 1
}
function release(): void {
  active -= 1
  waiting.shift()?.()
}

const update = async (item: UploadItem, patch: Partial<UploadItem>, change?: UploadChange): Promise<UploadItem> => {
  const next = { ...item, ...patch }
  if (cancelled.has(item.clientId)) return next
  await putUpload(next).catch(() => undefined)
  // The cancel can land while this write is in flight; the cleanup may already have listed the queue.
  if (cancelled.has(item.clientId)) {
    await deleteUpload(item.id).catch(() => undefined)
    return next
  }
  change?.(next)
  return next
}

async function uploadTus(item: UploadItem, change: UploadChange | undefined, signal: AbortSignal, attempt = 0): Promise<UploadItem> {
  // The tus chunk downloads alongside the ticket request; a cancel during either wait must stop before any Upload exists.
  const [endpoint, { Upload }] = await Promise.all([directUrl(`/api/tasks/${encodeURIComponent(item.taskId)}/files/tus`, item.taskId), import('tus-js-client')])
  if (signal.aborted || cancelled.has(item.clientId)) return item
  const ticket = new URL(endpoint, location.origin).searchParams.get('ticket')
  const metadata = { filename: item.name, sha256: item.sha256, transform: item.transform }
  const options: UploadOptions = {
    endpoint,
    metadata,
    chunkSize: /2g/.test((navigator as Navigator & { connection?: { effectiveType?: string } }).connection?.effectiveType ?? '') ? 256 * 1024 : CHUNK,
    retryDelays: [0, 1000, 2000, 4000, 8000],
    storeFingerprintForResuming: false,
    uploadDataDuringCreation: item.size <= CHUNK,
    ...(item.uploadUrl ? { uploadUrl: new URL(item.uploadUrl, location.origin).href } : {}),
    headers: { 'x-atelier-source': 'web', ...(ticket ? { 'x-zing-ticket': ticket } : {}) },
    onProgress: (sent, total) => {
      void update(item, { offset: sent, size: total }, change)
    },
    onSuccess: () => undefined,
    onError: (error) => {
      void error
    },
    onAfterResponse: (_request, response) => {
      const stored = response.getHeader('x-atelier-stored-path')
      if (stored) item = { ...item, storedPath: decodeURIComponent(stored) }
    },
  }
  const { promise, resolve, reject } = Promise.withResolvers<UploadItem>()
  const upload = new Upload(item.blob, options)
  // Aborting a started upload settles nothing by itself; resolve so the slot and the update hold are released.
  const stop = (): void => {
    void Promise.resolve(upload.abort(true)).catch(() => undefined)
    resolve(item)
  }
  signal.addEventListener('abort', stop, { once: true })
  upload.options.onSuccess = () => {
    const stored = upload.url ? new URL(upload.url, globalThis.location.origin).pathname : item.uploadUrl
    resolve({ ...item, state: 'done', offset: item.size, ...(stored ? { uploadUrl: stored } : {}) })
  }
  upload.options.onError = (error) => reject(error)
  upload.start()
  if (!cancelled.has(item.clientId)) {
    const record = { ...item, state: 'uploading' as const, uploadUrl: upload.url ? new URL(upload.url, globalThis.location.origin).pathname : item.uploadUrl }
    void putUpload(record).then(() => (cancelled.has(item.clientId) ? deleteUpload(item.id) : undefined)).catch(() => undefined)
  }
  return promise.finally(() => signal.removeEventListener('abort', stop))
}

export function classify(failure: unknown): string {
  const message = failure instanceof Error ? failure.message : String(failure)
  if (/413|too large|太大/i.test(message)) return '文件超过 512 MB'
  if (/415|类型|格式/i.test(message)) return '这种格式不支持'
  if (/5\d\d|服务器/.test(message)) return '服务器出错，稍后重试'
  if (!navigator.onLine) return '网络断了，恢复后会接着传'
  if (isMissingChunk(failure) || /Failed to fetch|network|load failed|timeout/i.test(message)) return '网络不稳，点重试接着传'
  return message
}

async function execute(item: UploadItem, change?: UploadChange, signal?: AbortSignal): Promise<UploadItem> {
  const controller = new AbortController()
  const own = controllers.get(item.clientId) ?? new Set()
  own.add(controller)
  controllers.set(item.clientId, own)
  signal?.addEventListener('abort', () => controller.abort(), { once: true })
  signal = signal ?? controller.signal
  await slot()
  try {
    if (signal.aborted || cancelled.has(item.clientId)) return item
    let current = await update(item, { state: 'preparing', attempts: item.attempts + 1 }, change)
    if (!current.sha256) {
      const prepared = await prepare(item.blob as File)
      current = await update(current, { blob: prepared.blob, name: prepared.name, sourceName: item.name, transform: prepared.transform, sha256: prepared.sha256, size: prepared.blob.size }, change)
    }
    if (signal.aborted) return item
    const precheck = await directFetch(`/api/tasks/${encodeURIComponent(item.taskId)}/files/precheck`, item.taskId, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sha256: current.sha256, size: current.size, name: current.name, transform: current.transform }),
    })
    const text = await precheck.text()
    if (signal.aborted) return item
    const hit = (text ? JSON.parse(text) : {}) as { path?: string; error?: { message?: string } }
    if (hit.path) return await update(current, { state: 'done', storedPath: hit.path, offset: current.size }, change)
    if (precheck.status === 429) throw new Error(hit.error?.message ?? '今天的上传到上限了')
    if (!precheck.ok) throw new Error(`服务器出错（${precheck.status}）`)
    current = await update(current, { state: 'uploading' }, change)
    if (signal.aborted) return item
    return await uploadTus(current, change, signal)
  } catch (failure) {
    return await update(item, { state: 'failed', error: classify(failure) }, change)
  } finally {
    own.delete(controller)
    if (own.size === 0) controllers.delete(item.clientId)
    // A record put in flight before the cancel can still land after the cleanup listed the queue.
    if (cancelled.has(item.clientId)) void deleteUpload(item.id).catch(() => undefined)
    release()
  }
}

/** Queues the files for one message; resolves with their uploads paths. */
export async function enqueueUploads(userId: string, taskId: string, clientId: string, files: File[], change?: UploadChange): Promise<string[]> {
  const items: UploadItem[] = files.map((file) => ({
    id: randomId(),
    userId,
    clientId,
    taskId,
    name: file.name,
    sourceName: file.name,
    size: file.size,
    mime: file.type,
    sha256: '',
    transform: 'none',
    state: 'queued',
    offset: 0,
    attempts: 0,
    blob: file,
  }))
  if (cancelled.has(clientId)) return items.map(() => '')
  await Promise.all(items.map((item) => putUpload(item)))
  if (cancelled.has(clientId)) {
    await Promise.all(items.map((item) => deleteUpload(item.id)))
    return items.map(() => '')
  }
  for (const item of items) if (item.size > LIMIT) await update(item, { state: 'failed', error: '文件超过 512 MB' }, change)
  const done = await Promise.all(items.map((item) => (item.size > LIMIT ? item : run(item, change))))
  return done.map((item) => item.storedPath ?? '')
}

/** Resumes unfinished rows after a reload, keyed by their message client id. */
export async function resumeUploads(userId: string, changes: Map<string, UploadChange>): Promise<void> {
  const rows = await listUploads(userId)
  const active: Promise<UploadItem>[] = []
  for (const item of rows) {
    const change = changes.get(item.clientId)
    if (!change) continue
    change(item)
    if (item.state === 'done') continue
    const current = (await getUpload(item.id)) ?? item
    active.push(run(current, change))
  }
  await Promise.all(active)
}

export function run(item: UploadItem, change?: UploadChange): Promise<UploadItem> {
  const live = running.get(item.id)
  if (live) return live
  const promise = execute(item, change).finally(() => running.delete(item.id))
  running.set(item.id, promise)
  return promise
}

/** Reloaded page: finish this message's files and hand back their stored paths. */
export async function waitUploads(userId: string, clientId: string): Promise<UploadItem[]> {
  const rows = (await listUploads(userId)).filter((one) => one.clientId === clientId)
  const changes = new Map<string, UploadChange>()
  for (const one of rows) changes.set(one.clientId, () => undefined)
  await Promise.all(rows.filter((one) => one.state !== 'done').map((one) => run(one)))
  return (await listUploads(userId)).filter((one) => one.clientId === clientId)
}

export function abortUploads(clientId: string): void {
  cancelled.add(clientId)
  for (const controller of controllers.get(clientId) ?? []) controller.abort()
}

export async function cleanupUploads(userId: string, clientId: string): Promise<void> {
  for (const item of await listUploads(userId)) if (item.clientId === clientId) await deleteUpload(item.id)
}

export async function removeUpload(id: string): Promise<void> {
  await deleteUpload(id)
}
