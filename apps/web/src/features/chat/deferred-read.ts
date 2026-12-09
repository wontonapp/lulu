import { dropOnSignOut } from '@/lib/kept'

interface PendingRead {
  seq: number
  timer: number | null
}

const pending = new Map<string, PendingRead>()

/** Keeps the newest message line the reader actually saw. */
export function rememberRead(taskId: string, seq: number): void {
  const old = pending.get(taskId)
  if (old && old.seq >= seq) return
  if (old?.timer !== null && old?.timer !== undefined) window.clearTimeout(old.timer)
  pending.set(taskId, { seq, timer: null })
}

export function cancelRead(taskId: string): void {
  const old = pending.get(taskId)
  if (!old) return
  if (old.timer !== null) window.clearTimeout(old.timer)
  pending.delete(taskId)
}

export function takeRead(taskId: string): number | undefined {
  const old = pending.get(taskId)
  if (!old) return undefined
  if (old.timer !== null) window.clearTimeout(old.timer)
  pending.delete(taskId)
  return old.seq
}

/** Reports the remembered line after `delay`; a later call replaces the timer. */
export function scheduleRead(taskId: string, delay: number, send: (seq: number) => void): void {
  const old = pending.get(taskId)
  if (!old) return
  if (old.timer !== null) window.clearTimeout(old.timer)
  old.timer = window.setTimeout(() => {
    pending.delete(taskId)
    send(old.seq)
  }, delay)
}

function clearAll(): void {
  for (const item of pending.values()) if (item.timer !== null) window.clearTimeout(item.timer)
  pending.clear()
}

dropOnSignOut(clearAll)
