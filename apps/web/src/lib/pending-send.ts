import { useCallback, useEffect, useRef, useState } from 'react'

/** A sentence on its way to the server, until the server confirms it. */
export interface PendingSend {
  clientId: string
  text: string
  files: File[]
  status: 'sending' | 'failed'
  /** True when the keyboard was just busy, so the server may hold the burst. */
  typing?: boolean
}

const ACK_WAIT_MS = 5000

export function newClientId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function read(key: string | undefined): PendingSend[] {
  if (!key) return []
  try {
    const raw = JSON.parse(sessionStorage.getItem(key) ?? '[]') as { clientId?: unknown; text?: unknown }[]
    return raw
      .filter((row) => typeof row.clientId === 'string' && typeof row.text === 'string')
      .map((row) => ({ clientId: row.clientId as string, text: row.text as string, files: [], status: 'failed' as const }))
  } catch {
    return []
  }
}

/**
 * Optimistic sends with one client id per sentence. The same id is reused on
 * retry, so a request whose response was lost cannot write the sentence twice.
 * Five seconds without an answer turns the bubble into "not sent"; the request
 * keeps running, and a late answer still settles it. Unconfirmed rows live in
 * sessionStorage, so a refresh keeps them. Uploaded files cannot be restored.
 */
export function usePendingSends(send: (text: string, files: File[], clientId: string, typing?: boolean) => Promise<void>, key?: string) {
  const storage = key ? `atelier.pending.${key}` : null
  const [items, setItems] = useState<PendingSend[]>(() => read(storage ?? undefined))
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      for (const timer of timers.current.values()) clearTimeout(timer)
      timers.current.clear()
    }
  }, [])

  useEffect(() => {
    if (!storage) return
    try {
      if (items.length === 0) sessionStorage.removeItem(storage)
      else sessionStorage.setItem(storage, JSON.stringify(items.map(({ clientId, text }) => ({ clientId, text }))))
    } catch {
      // Private mode: the in-memory list still works.
    }
  }, [items, storage])

  const patch = useCallback((clientId: string, status: PendingSend['status']) => {
    if (!alive.current) return
    setItems((rows) => rows.map((row) => (row.clientId === clientId ? { ...row, status } : row)))
  }, [])

  const wait = useCallback(
    (clientId: string) => {
      clearTimeout(timers.current.get(clientId))
      timers.current.set(
        clientId,
        setTimeout(() => {
          timers.current.delete(clientId)
          patch(clientId, 'failed')
        }, ACK_WAIT_MS),
      )
    },
    [patch],
  )

  const settle = useCallback((clientId: string) => {
    clearTimeout(timers.current.get(clientId))
    timers.current.delete(clientId)
    if (alive.current) setItems((rows) => rows.filter((row) => row.clientId !== clientId))
  }, [])

  const run = useCallback(
    async (item: PendingSend, retrying = false) => {
      wait(item.clientId)
      try {
        await send(item.text, item.files, item.clientId, retrying ? false : item.typing)
        settle(item.clientId)
      } catch {
        if (alive.current) {
          clearTimeout(timers.current.get(item.clientId))
          timers.current.delete(item.clientId)
          patch(item.clientId, 'failed')
        }
        throw new Error('send failed')
      }
    },
    [patch, send, settle, wait],
  )

  const submit = useCallback(
    (text: string, files: File[], typing?: boolean): Promise<void> => {
      const item: PendingSend = { clientId: newClientId(), text, files, status: 'sending', typing }
      setItems((rows) => [...rows, item])
      return run(item)
    },
    [run],
  )

  const retry = useCallback(
    (clientId: string): Promise<void> => {
      const item = items.find((row) => row.clientId === clientId)
      if (!item) return Promise.resolve()
      patch(clientId, 'sending')
      return run(item, true)
    },
    [items, patch, run],
  )

  return { items, submit, retry }
}
