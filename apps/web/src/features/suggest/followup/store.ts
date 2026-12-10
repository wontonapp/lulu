import { useMemo } from 'react'

import type { WireEvent } from '@/lib/task-view'

export interface FollowUpItem {
  label: string
  prompt: string
}

export interface FollowUpSet {
  roundId: string
  items: FollowUpItem[]
}

function parse(payload: Record<string, unknown>): FollowUpSet | null {
  const roundId = typeof payload.roundId === 'string' ? payload.roundId : ''
  const raw = Array.isArray(payload.items) ? payload.items : []
  const items = raw.flatMap((one): FollowUpItem[] => {
    if (one === null || typeof one !== 'object') return []
    const label = 'label' in one && typeof one.label === 'string' ? one.label : ''
    const prompt = 'prompt' in one && typeof one.prompt === 'string' ? one.prompt : label
    return label === '' || prompt === '' ? [] : [{ label, prompt }]
  })
  return roundId === '' || items.length === 0 ? null : { roundId, items }
}

/**
 * The newest round's follow-ups: the live event wins, the task page's stored
 * copy seeds the first paint after a reload. A newer user line or round wipes
 * both, so an earlier reply's chips never outlive it.
 *
 * Coming back to the page replays the journal from the oldest round still
 * open, which can reach back past the seed's own round; that round starting
 * again in the replay is not news, and must not take the chips away until
 * their own event comes round.
 */
export function useFollowUps(events: readonly WireEvent[], seed?: FollowUpSet | null): FollowUpSet | null {
  return useMemo(() => {
    let found: FollowUpSet | null | undefined
    let started: string | null = null
    let saidSince = false
    for (const event of events) {
      if (event.kind === 'round.follow_ups') {
        found = parse(event.payload)
        continue
      }
      if (event.kind === 'round.started') {
        started = typeof event.payload.roundId === 'string' ? event.payload.roundId : null
        saidSince = false
        found = null
      } else if (event.kind === 'message.user') {
        // Every round opens with its own user line; only a later one is news.
        const own = started !== null && (event.payload.roundId === started || event.payload.messageId === started)
        if (!own) saidSince = true
        found = null
      }
    }
    if (found === undefined) return seed ?? null
    if (found === null && seed && started === seed.roundId && !saidSince) return seed
    return found
  }, [events, seed])
}
