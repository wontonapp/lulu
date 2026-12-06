import type { Marker, WireEvent } from '@/lib/task-view'

/**
 * Replay stops and "work time" for the timeline. A task's clock only runs
 * while it works: a turn starts at the creation or the user's message and
 * stops at waiting, interruption or a terminal status. Housekeeping events
 * after the last turn (a preview restarted an hour later) are not stops and
 * add no time.
 */
export interface WorkWindow {
  startSeq: number
  endSeq: number
  startMs: number
  endMs: number
}

const OPENS = new Set(['task.created', 'message.user'])
const BREAKS = new Set(['waiting_user', 'interrupted', 'cancelled', 'failed', 'done'])

const ts = (event: WireEvent): number => Date.parse(event.ts)

export function timelineModel(events: readonly WireEvent[], markers: readonly Marker[], nowMs: number): {
  windows: WorkWindow[]
  endSeq: number
  stops: number[]
  totalMs: number
} {
  const windows: WorkWindow[] = []
  let open: { seq: number; ms: number } | null = null
  for (const event of events) {
    if (OPENS.has(event.kind)) {
      open = { seq: event.seq, ms: ts(event) }
      continue
    }
    if (event.kind !== 'task.status') continue
    const status = String(event.payload.status ?? '')
    if (!BREAKS.has(status) || !open) continue
    windows.push({ startSeq: open.seq, endSeq: event.seq, startMs: open.ms, endMs: ts(event) })
    open = null
  }
  const last = events.at(-1)
  const lastSeq = last?.seq ?? 0
  if (open && last) windows.push({ startSeq: open.seq, endSeq: lastSeq, startMs: open.ms, endMs: Math.max(nowMs, ts(last)) })
  const endSeq = windows.at(-1)?.endSeq ?? lastSeq
  const startSeq = windows[0]?.startSeq ?? (events[0]?.seq ?? 0)
  const stops = markers.filter((marker) => marker.seq >= startSeq && marker.seq <= endSeq).map((marker) => marker.seq)
  if (endSeq && stops.at(-1) !== endSeq) stops.push(endSeq)
  return {
    windows,
    endSeq,
    stops,
    totalMs: windows.reduce((sum, window) => sum + (window.endMs - window.startMs), 0),
  }
}

/** Worked milliseconds from the first turn up to `seq`. */
export function workedUntil(windows: readonly WorkWindow[], atMs: number): number {
  let sum = 0
  for (const window of windows) {
    if (atMs <= window.startMs) break
    sum += Math.max(0, Math.min(atMs, window.endMs) - window.startMs)
  }
  return sum
}

/** Time of the last event at or before `seq`. */
export function timeAt(events: readonly WireEvent[], seq: number): number {
  let lo = 0
  let hi = events.length - 1
  let best = 0
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if ((events[mid]?.seq ?? 0) <= seq) {
      best = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return events[best] ? ts(events[best]!) : 0
}
