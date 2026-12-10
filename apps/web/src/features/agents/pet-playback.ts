import { useCallback, useEffect, useRef, useState } from 'react'

import type { AgentClip } from './model'
import { resolveClip } from './view'

export interface PetClipEvent {
  seq: number
  name: string
  mode: 'loop' | 'once'
  transformId?: string
  minPlayMs?: number
}

interface Playable { transformId: string; clips: AgentClip[] }

/** A pass with no end by this long is a clip that stalled or failed to load. */
const STALLED_MS = 12_000

/**
 * Holds a clip for at least one play and minPlayMs, at most two plays or 12
 * seconds, before the newest one replaces it. Those limits are only read where
 * a pass ends: a pass under way always runs out, so the pet never jumps from
 * the middle of one clip into the next. Clips never use the native loop: every
 * pass must end so the next queued clip can start.
 */
export function usePetPlayback(event: PetClipEvent | null, ownClips: AgentClip[], unlocked: Playable[]) {
  const [current, setCurrent] = useState<{ event: PetClipEvent; clip: AgentClip; started: number; plays: number } | null>(null)
  const [token, setToken] = useState(0)
  const pending = useRef<PetClipEvent | null>(null)
  const lastSeq = useRef(0)

  const resolve = useCallback((next: PetClipEvent): AgentClip | null => {
    if (next.transformId) {
      const clips = unlocked.find((row) => row.transformId === next.transformId)?.clips ?? []
      return clips.find((clip) => clip.kind !== 'image' && !clip.pending && !clip.failed) ?? null
    }
    return resolveClip(ownClips, next.name)
  }, [ownClips, unlocked])

  const start = useCallback((next: PetClipEvent) => {
    const clip = resolve(next)
    if (!clip) {
      pending.current = null
      return false
    }
    setCurrent({ event: next, clip, started: Date.now(), plays: 0 })
    setToken((value) => value + 1)
    return true
  }, [resolve])

  const handOver = useCallback(() => {
    const waiting = pending.current
    pending.current = null
    if (!waiting || !start(waiting)) setCurrent(null)
  }, [start])

  const advance = useCallback(() => {
    if (!current) return
    const elapsed = Date.now() - current.started
    const next = current.plays + 1
    const tooLong = elapsed >= 12_000 || next >= 2
    if (!tooLong && (next < 1 || elapsed < (current.event.minPlayMs ?? 0))) {
      setCurrent({ ...current, plays: next })
      setToken((value) => value + 1)
      return
    }
    handOver()
  }, [current, handOver])

  useEffect(() => {
    if (!event) return
    if (event.seq === lastSeq.current) return
    if (!resolve(event)) {
      if (unlocked.length === 0) pending.current = event
      return
    }
    lastSeq.current = event.seq
    if (current) pending.current = event
    else start(event)
  }, [current, event, resolve, start, unlocked.length])

  // `current` is a new object for every pass, so each pass gets its own wait.
  // The server's minimum is at least the clip's length; longer clips get longer.
  const handOverRef = useRef(handOver)
  handOverRef.current = handOver
  useEffect(() => {
    if (!current) return
    const timer = setTimeout(() => handOverRef.current(), Math.max(STALLED_MS, (current.event.minPlayMs ?? 0) + 4_000))
    return () => clearTimeout(timer)
  }, [current])

  return {
    clip: current?.clip ?? null,
    mode: current?.event.mode ?? 'loop',
    motion: current !== null,
    token,
    ended: advance,
  }
}
