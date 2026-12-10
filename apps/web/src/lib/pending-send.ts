import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { onlineManager } from '@tanstack/react-query'

import { ApiError } from '@/lib/api'
import { describeError } from '@/lib/errors'
import { randomId } from '@/lib/random-id'
import { pendingSideChatId } from '@/features/agents/open-side'
import { acquireUpdateHold, useUpdateHold } from './use-update-hold'
import { listUploads, type UploadItem } from './upload-queue'
import { abortUploads, cleanupUploads, resumeUploads } from './upload-files'

/** A sentence on its way to the server, until the server confirms it. */
export interface PendingSend {
  clientId: string
  text: string
  files: File[]
  attachments: UploadItem[]
  status: 'sending' | 'delivered' | 'read' | 'failed'
  /** True when the keyboard was just busy, so the server may hold the burst. */
  typing?: boolean
  error?: string
  /** Network-shaped failures may be retried automatically once. */
  retryable?: boolean
  autoRetried?: boolean
}

export type SendResult = { messageId?: string; duplicate?: boolean }

const ACK_WAIT_MS = 5000

export function newClientId(): string {
  return randomId()
}

type Stored = { clientId: string; text: string; status: PendingSend['status']; error?: string; retryable?: boolean; autoRetried?: boolean }

const stored = ({ clientId, text, status, error, retryable, autoRetried }: PendingSend): Stored => ({
  clientId,
  text,
  status,
  ...(error ? { error } : {}),
  ...(retryable ? { retryable } : {}),
  ...(autoRetried ? { autoRetried } : {}),
})

function read(key: string | undefined): PendingSend[] {
  if (!key) return []
  try {
    const raw = JSON.parse(sessionStorage.getItem(key) ?? '[]') as Stored[]
    return raw
      .filter((row) => typeof row.clientId === 'string' && typeof row.text === 'string')
      .map((row) => ({
        clientId: row.clientId,
        text: row.text,
        files: [],
        attachments: [],
        status: row.status === 'delivered' || row.status === 'read' ? row.status : 'failed',
        ...(typeof row.error === 'string' ? { error: row.error } : {}),
        ...(row.retryable ? { retryable: true } : {}),
        ...(row.autoRetried ? { autoRetried: true } : {}),
      }))
  } catch {
    return []
  }
}

function networkFailure(failure: unknown): boolean {
  if (!(failure instanceof ApiError)) return true
  return failure.status === 0 || failure.status === 408 || failure.status === 429 || failure.status >= 500
}

/**
 * Optimistic sends with one client id per sentence. The same id is reused on
 * retry, so a request whose response was lost cannot write the sentence twice.
 * Five seconds without an answer turns the bubble into "not sent"; the request
 * keeps running, and a late answer still settles it. Failed rows live in
 * sessionStorage, so an offline sentence survives a refresh and can be resent.
 * A restarted network resends each retryable failure once, one at a time.
 */
export function usePendingSends(send: (text: string, files: File[], clientId: string, typing: boolean | undefined, row: (item: UploadItem) => void, ack: () => void, attachments: UploadItem[]) => Promise<SendResult | void>, key?: string, owner?: string) {
  const storage = key && owner ? `atelier.pending.${owner}.${key}` : null
  const [items, setItems] = useState<PendingSend[]>(() => read(storage ?? undefined))
  const [resuming, setResuming] = useState(false)
  useUpdateHold(resuming || items.some((item) => item.status === 'sending' || (item.status === 'failed' && item.retryable === true && item.autoRetried !== true)))
  const itemsRef = useRef(items)
  itemsRef.current = items
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const attempts = useRef(new Map<string, number>())
  const alive = useRef(true)
  const storageRef = useRef(storage)
  const skipPersist = useRef(false)
  const sendRef = useRef(send)
  sendRef.current = send

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      for (const timer of timers.current.values()) clearTimeout(timer)
    }
  }, [])

  // Another chat reuses this hook; take its own rows, carrying an in-flight
  // first sentence over from /side/new to the side chat it just created.
  useLayoutEffect(() => {
    if (storageRef.current === storage) return
    const prev = storageRef.current
    const created = pendingSideChatId()
    const carrying = prev?.endsWith('.new') === true && created !== null && storage === `${prev.slice(0, -'.new'.length)}.${created}`
    // Only the first sentence still on the wire belongs to the chat that was
    // just created; failed drafts stay with /side/new.
    const carried = carrying ? itemsRef.current.filter((item) => item.status === 'sending') : []
    const kept = new Set(carried.map((item) => item.clientId))
    storageRef.current = storage
    for (const [clientId, timer] of timers.current) if (!kept.has(clientId)) { clearTimeout(timer); timers.current.delete(clientId) }
    for (const clientId of attempts.current.keys()) if (!kept.has(clientId)) attempts.current.delete(clientId)
    const own = read(storage ?? undefined)
    const merged = [...own, ...carried.filter((item) => !own.some((row) => row.clientId === item.clientId))]
    skipPersist.current = true
    setItems(merged)
    if (prev && carried.length > 0) {
      try {
        const rest = read(prev).filter((item) => !kept.has(item.clientId))
        if (rest.length === 0) sessionStorage.removeItem(prev)
        else sessionStorage.setItem(prev, JSON.stringify(rest.map(stored)))
      } catch {
        // Old key may already be gone.
      }
    }
    if (storage && carrying) for (const item of carried) if (item.status === 'sending') {
      const target = storage
      try {
        const rows = read(target)
        sessionStorage.setItem(target, JSON.stringify([...rows, { clientId: item.clientId, text: item.text, status: 'sending' }]))
      } catch {
        // In-memory state still carries it.
      }
    }
  }, [storage])

  useEffect(() => {
    if (!storage || storageRef.current !== storage) return
    if (skipPersist.current) {
      skipPersist.current = false
      return
    }
    try {
      if (items.length === 0) sessionStorage.removeItem(storage)
      else sessionStorage.setItem(storage, JSON.stringify(items.map(stored)))
    } catch {
      // Private mode or a full quota: keep the in-memory copy.
    }
  }, [items, storage])

  const patch = useCallback((clientId: string, status: PendingSend['status'], extra: Partial<PendingSend> = {}) => {
    if (!alive.current) return
    setItems((rows) => rows.map((row) => (row.clientId === clientId ? { ...row, status, ...extra } : row)))
  }, [])

  const run = useCallback(
    async (item: PendingSend, automatic = false, deliver = sendRef.current) => {
      const release = acquireUpdateHold()
      const attempt = (attempts.current.get(item.clientId) ?? 0) + 1
      attempts.current.set(item.clientId, attempt)
      const latest = (): boolean => attempts.current.get(item.clientId) === attempt
      try {
        const result = await deliver(item.text, item.files, item.clientId, automatic ? false : item.typing, (one) => row(item.clientId, one), () => ack(item.clientId), item.attachments)
        clearTimeout(timers.current.get(item.clientId))
        timers.current.delete(item.clientId)
        if (!result?.messageId) throw new Error('服务器没有回执')
        patch(item.clientId, 'delivered', { ...(item.error ? { error: '' } : {}) })
        if (owner) void cleanupUploads(owner, item.clientId)
      } catch (failure) {
        clearTimeout(timers.current.get(item.clientId))
        timers.current.delete(item.clientId)
        if (!latest()) return
        const copy = describeError(failure)
        // The menu's 重新发送 is the next step, so the round's hint would repeat it.
        patch(item.clientId, 'failed', { error: copy.title, retryable: networkFailure(failure) })
      } finally {
        release()
      }
    },
    [patch],
  )

  const submit = useCallback(
    (text: string, files: File[], typing?: boolean): Promise<void> => {
      const item: PendingSend = { clientId: newClientId(), text, files, attachments: [], status: 'sending', typing, retryable: true }
      setItems((rows) => [...rows, item])
      return run(item)
    },
    [run],
  )

  const ack = useCallback(
    (clientId: string) => {
      clearTimeout(timers.current.get(clientId))
      timers.current.set(
        clientId,
        setTimeout(() => {
          timers.current.delete(clientId)
          patch(clientId, 'failed', { error: '网络响应太慢，还没收到回执', retryable: true })
        }, ACK_WAIT_MS),
      )
    },
    [patch],
  )

  const row = useCallback((clientId: string, item: UploadItem) => {
    setItems((rows) => rows.map((entry) => {
      if (entry.clientId !== clientId) return entry
      const rest = entry.attachments.filter((one) => one.id !== item.id)
      return { ...entry, attachments: [...rest, item] }
    }))
  }, [])

  const retry = useCallback(
    (clientId: string): Promise<void> => {
      const item = itemsRef.current.find((row) => row.clientId === clientId)
      if (!item || item.status === 'sending') return Promise.resolve()
      patch(clientId, 'sending', { error: '' })
      return run({ ...item, status: 'sending' }, true)
    },
    [patch, run],
  )

  // Reloaded page: blobs live in IndexedDB. Reattach them to their message and
  // finish the uploads before the text is allowed to go out again.
  useEffect(() => {
    if (!storage || !owner) {
      setResuming(false)
      return
    }
    let stopped = false
    setResuming(true)
    // A failed row with no text is only worth keeping when its files still have
    // upload records; otherwise a reload leaves a bubble with nothing to retry.
    const dropOrphans = (uploads: readonly UploadItem[]): void => {
      const known = new Set(uploads.map((one) => one.clientId))
      const drop = new Set(itemsRef.current.filter((item) => item.status === 'failed' && item.text.trim() === '' && !known.has(item.clientId)).map((item) => item.clientId))
      if (drop.size === 0) return
      for (const clientId of drop) {
        abortUploads(clientId)
        clearTimeout(timers.current.get(clientId))
        timers.current.delete(clientId)
        attempts.current.delete(clientId)
      }
      setItems((current) => current.filter((item) => !drop.has(item.clientId)))
    }
    void listUploads(owner).then(async (rows) => {
      if (stopped) return
      dropOrphans(rows)
      if (rows.length === 0) return
      const changes = new Map<string, (item: UploadItem) => void>()
      for (const one of rows) changes.set(one.clientId, (item) => row(one.clientId, item))
      await resumeUploads(owner, changes)
      if (stopped) return
      const done = new Set((await listUploads(owner)).filter((one) => one.state === 'done').map((one) => one.clientId))
      for (const item of itemsRef.current) {
        if (item.status === 'sending') continue
        const own = rows.filter((one) => one.clientId === item.clientId)
        if (own.length > 0 && own.every((one) => done.has(one.clientId))) await retry(item.clientId)
      }
    }).finally(() => {
      if (!stopped) setResuming(false)
    })
    return () => {
      stopped = true
      setResuming(false)
    }
  }, [owner, retry, row, storage])

  /** Server rows own these ids now; only a matching clientId retires a pending copy. */
  const reconcile = useCallback((rows: readonly { clientId?: string | null }[]) => {
    if (rows.length === 0) return
    const wanted = new Set(rows.flatMap((row) => (row.clientId ? [row.clientId] : [])))
    setItems((current) => {
      const gone = current.filter((row) => wanted.has(row.clientId))
      if (gone.length === 0) return current
      for (const row of gone) {
        abortUploads(row.clientId)
        if (owner) void cleanupUploads(owner, row.clientId)
        clearTimeout(timers.current.get(row.clientId))
        timers.current.delete(row.clientId)
        attempts.current.delete(row.clientId)
      }
      return current.filter((row) => !wanted.has(row.clientId))
    })
  }, [owner])

  const remove = useCallback((clientId: string) => {
    abortUploads(clientId)
    // Records left behind would be resumed on the next open and upload a file no message refers to.
    if (owner) void cleanupUploads(owner, clientId)
    clearTimeout(timers.current.get(clientId))
    timers.current.delete(clientId)
    attempts.current.delete(clientId)
    setItems((rows) => rows.filter((row) => row.clientId !== clientId))
  }, [owner])

  const markRead = useCallback((clientIds: readonly string[]) => {
    if (clientIds.length === 0) return
    const wanted = new Set(clientIds)
    setItems((rows) => {
      let changed = false
      const next = rows.map((row) => {
        if (!wanted.has(row.clientId) || row.status === 'read') return row
        changed = true
        return { ...row, status: 'read' as const }
      })
      return changed ? next : rows
    })
  }, [])

  // TanStack Query's onlineManager is the app-wide network state (R74).
  // Subscribe even while offline: the page may be opened without a network and
  // must still resend once it comes back.
  useEffect(() => {
    const origin = storage
    let stopped = false
    let running = false
    const resend = async (): Promise<void> => {
      if (running) return
      running = true
      try {
        for (const item of itemsRef.current) {
          if (stopped || storageRef.current !== origin) return
          if (item.status !== 'failed' || !item.retryable || item.autoRetried) continue
          patch(item.clientId, 'sending', { autoRetried: true, error: '' })
          // The storage check above means this ref now belongs to the same chat.
          await run({ ...item, status: 'sending' }, true, sendRef.current)
        }
      } finally {
        running = false
      }
    }
    const unsubscribe = onlineManager.subscribe((isOnline) => {
      if (isOnline) void resend()
    })
    // The storage reset above lands in the layout phase; wait one microtask so
    // this effect reads the new chat's rows, not the old chat's snapshot.
    if (onlineManager.isOnline()) queueMicrotask(() => { if (!stopped) void resend() })
    return () => {
      stopped = true
      unsubscribe()
    }
  }, [patch, run, storage])

  return useMemo(() => ({ items, submit, retry, remove, reconcile, markRead, ack, row }), [items, submit, retry, remove, reconcile, markRead, ack, row])
}

