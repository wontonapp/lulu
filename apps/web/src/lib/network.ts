import { onlineManager } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { classifyError, isApiError } from '@/lib/api'

export type NetStatus = 'online' | 'slow' | 'reconnecting' | 'offline' | 'server_error'
export type StreamHealth = 'live' | 'reconnecting'

interface NetworkState {
  status: NetStatus
  stream: StreamHealth
  /** Increments only after a confirmed outage is really over. */
  recovery: number
  /** When the link went bad, or null while it is fine; every view times its signs from this one moment. */
  since: number | null
}

type Listener = (state: NetworkState) => void

const PROBE_DELAYS = [1_000, 3_000, 9_000, 30_000]
const PROBE_TIMEOUT_MS = 5_000
const listeners = new Set<Listener>()
const streams = new Map<string, StreamHealth>()
let status: NetStatus = typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'online'
let timeouts = 0
let probeTimer: number | null = null
let probeStep = 0
let probing: AbortController | null = null
let confirmedDown = false
let recovery = 0
let troubleSince: number | null = null

function streamState(): StreamHealth {
  for (const health of streams.values()) if (health === 'reconnecting') return 'reconnecting'
  return 'live'
}

function snapshot(): NetworkState {
  const stream = streamState()
  if (status === 'online' && stream === 'live') troubleSince = null
  else troubleSince ??= Date.now()
  return { status, stream, recovery, since: troubleSince }
}

function emit(): void {
  const state = snapshot()
  for (const listener of listeners) listener(state)
}

function set(next: NetStatus): void {
  if (next === status) return
  if (next === 'offline' || next === 'reconnecting') onlineManager.setOnline(false)
  status = next
  emit()
}

function visible(): boolean {
  return typeof document === 'undefined' || document.visibilityState === 'visible'
}

function online(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine
}

function stopProbe(): void {
  if (probeTimer !== null) window.clearTimeout(probeTimer)
  probeTimer = null
  probing?.abort()
  probing = null
}

function scheduleProbe(): void {
  if (probeTimer !== null || probing !== null) return
  if (!visible() || !online()) return
  const delay = PROBE_DELAYS[Math.min(probeStep, PROBE_DELAYS.length - 1)]
  probeStep += 1
  probeTimer = window.setTimeout(() => {
    probeTimer = null
    void probe()
  }, delay)
}

/**
 * Plain fetch on purpose: while `onlineManager` is false every Query pauses,
 * including one that would do the checking. One probe at a time, 5 s cap.
 */
async function probe(): Promise<void> {
  if (probing !== null || !visible() || !online()) return
  const controller = new AbortController()
  probing = controller
  const timer = window.setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
  try {
    const response = await fetch('/healthz', { cache: 'no-store', signal: controller.signal })
    if (probing !== controller) return
    if (response.ok) {
      recovered()
      return
    }
    confirmedDown = true
    if (response.status < 500 && status !== 'server_error') set('reconnecting')
  } catch {
    // A newer recovery already settled this probe; its state wins.
    if (probing !== controller) return
    // Still no route to the server (or the 5 s cap hit).
    confirmedDown = true
  } finally {
    window.clearTimeout(timer)
    if (probing === controller) probing = null
  }
  if (!visible() || !online()) return
  if (status !== 'server_error' && status !== 'offline') set('reconnecting')
  scheduleProbe()
}

function recovered(): void {
  const wasDown = confirmedDown
  confirmedDown = false
  timeouts = 0
  probeStep = 0
  stopProbe()
  onlineManager.setOnline(true)
  if (wasDown) recovery += 1
  if (status !== 'online') set('online')
  else if (wasDown) emit()
}

/** Test-only: forget timers and counters left by another fake-timer case. */
export function resetNetworkForTest(): void {
  stopProbe()
  streams.clear()
  status = 'online'
  confirmedDown = false
  recovery = 0
  timeouts = 0
  probeStep = 0
  troubleSince = null
  onlineManager.setOnline(true)
  emit()
}

export function getNetworkState(): NetworkState {
  return snapshot()
}

/** A read or write came back; the route works. */
export function noteSuccess(): void {
  if (status === 'online') return
  recovered()
}

/** A request failed; transport and 5xx failures start a probe. */
export function noteFailure(error: unknown): void {
  const kind = classifyError(error)
  if (kind !== 'transport' && kind !== 'server') return
  timeouts = isApiError(error, 'timeout') ? timeouts + 1 : 0
  if (!online()) {
    confirmedDown = true
    set('offline')
    stopProbe()
    return
  }
  if (kind === 'server') {
    if (isApiError(error, 'api_down') && error.status >= 502) confirmedDown = true
    set('server_error')
  }
  else if (isApiError(error, 'timeout') && timeouts === 1) set('slow')
  else {
    confirmedDown = true
    set('reconnecting')
  }
  scheduleProbe()
}

/** A stream says it is down or back; several streams share the headline. */
export function noteStream(id: string, health: StreamHealth): void {
  streams.set(id, health)
  emit()
  if (health === 'reconnecting') scheduleProbe()
  else if (status !== 'online' && streamState() === 'live') recovered()
}

/** A stream unmounted or reached a terminal state. */
export function clearStream(id: string): void {
  if (!streams.delete(id)) return
  emit()
  if ((status === 'slow' || status === 'reconnecting') && streamState() === 'live') probeNow()
}

export function probeNow(): void {
  if (probeTimer !== null) window.clearTimeout(probeTimer)
  probeTimer = null
  void probe()
}

export function subscribeNetwork(listener: Listener): () => void {
  listeners.add(listener)
  listener(snapshot())
  return () => listeners.delete(listener)
}

if (typeof window !== 'undefined') {
  window.addEventListener('offline', () => {
    confirmedDown = true
    set('offline')
    stopProbe()
  })
  window.addEventListener('online', () => {
    timeouts = 0
    set('reconnecting')
    void probe()
  })
  const wake = (): void => {
    if (document.visibilityState === 'visible') {
      if (status !== 'online') void probe()
      else if (streamState() === 'reconnecting') void probe()
    } else {
      stopProbe()
    }
  }
  document.addEventListener('visibilitychange', wake)
  window.addEventListener('pageshow', wake)
  // Network Information API is not in lib.dom yet.
  const connection: EventTarget | undefined = (navigator as Navigator & { connection?: EventTarget }).connection
  connection?.addEventListener('change', wake)
}

/** Network headline for the link icon in the top bar; never call this per widget. */
export function useNetworkState(): NetworkState {
  const [current, setCurrent] = useState(snapshot)
  useEffect(() => subscribeNetwork(setCurrent), [])
  return current
}

/** How long the link stays bad before the top bar lights its icon, and before it also says why. */
const SHOW_AFTER_MS = 10_000
const SAY_AFTER_MS = 30_000

/**
 * What the top bar should show: `show` once the link has been bad for 10 s,
 * so the short drops of a phone between networks light nothing; `long` once
 * it has stayed bad for 30 s, when a sentence is worth the room.
 */
export function useLinkTrouble(): { status: NetStatus; stream: StreamHealth; bad: boolean; show: boolean; long: boolean } {
  const network = useNetworkState()
  const { since } = network
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (since === null) return
    const age = Date.now() - since
    setNow(Date.now())
    // A timer may fire a hair early; the moment it marks has still come.
    const timers = [SHOW_AFTER_MS, SAY_AFTER_MS].filter((at) => at > age).map((at) => window.setTimeout(() => setNow(Math.max(Date.now(), since + at)), at - age))
    return () => timers.forEach((timer) => window.clearTimeout(timer))
  }, [since])
  const bad = since !== null
  const age = bad ? now - since : 0
  return { status: network.status, stream: network.stream, bad, show: bad && age >= SHOW_AFTER_MS, long: bad && age >= SAY_AFTER_MS }
}
