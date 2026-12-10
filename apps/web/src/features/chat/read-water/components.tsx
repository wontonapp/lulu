import { createContext, useContext, useMemo, type ReactNode, type RefObject } from 'react'

import { Bubble, type BubbleProps } from '@/features/chat/bubble'
import { useSeenSeq } from '@/features/chat/seen-seq'

import { tintProps } from './tint'
import { useWaterEnabled } from './settings'
import { useReadWater } from './use-read-water'

interface Scope {
  boundary: number
  enabled: boolean
}

const UnreadWater = createContext<Scope>({ boundary: Number.MAX_SAFE_INTEGER, enabled: false })

/** Pegs bubbles to the unread boundary for one chat. Renders no element. */
export function ReadWater({
  viewport,
  firstUnreadSeq,
  ready,
  maxSeq,
  resetKey,
  enabled,
  onSeen,
  children,
}: {
  viewport: RefObject<HTMLElement | null>
  firstUnreadSeq: number | null | undefined
  ready: boolean
  maxSeq: number
  resetKey: string
  enabled: boolean
  onSeen: ((seq: number) => void) | undefined
  children: ReactNode
}) {
  const on = useWaterEnabled()
  // Stock confirmation while the water is off; the water runs its own stricter
  // watermark when on, so only one of the two ever reports.
  useSeenSeq(viewport, onSeen ?? (() => undefined), enabled && !on)
  const boundary = useReadWater(viewport, firstUnreadSeq, ready, maxSeq, resetKey, enabled && on, onSeen)
  const value = useMemo(() => ({ boundary, enabled: enabled && on }), [boundary, enabled, on])
  // The provider stays mounted so flipping the switch does not remount the list.
  return <UnreadWater.Provider value={value}>{children}</UnreadWater.Provider>
}

const useWaterAttrs = (waterKey: string, seq: number | undefined, hue = 'lulu', off = false): Record<string, string | number> => {
  const { boundary, enabled } = useContext(UnreadWater)
  if (off || !enabled || seq === undefined || seq <= boundary) return {}
  return tintProps(waterKey, seq, hue)
}

/** A chat bubble that wears the water by itself when it is unread. */
export function WaterBubble({ waterKey, seq, hue, off, ...props }: BubbleProps & { waterKey: string; seq: number | undefined; hue?: string; off?: boolean }) {
  return <Bubble {...useWaterAttrs(waterKey, seq, hue, off)} {...props} />
}

/** A bubble of another kind (card, picture): its row carries the water. */
export function WaterRow({ waterKey, seq, hue = 'lulu', off, children }: { waterKey: string; seq: number | undefined; hue?: string; off?: boolean; children: ReactNode }) {
  const { enabled } = useContext(UnreadWater)
  const attrs = useWaterAttrs(waterKey, seq, hue, off)
  // Off: hand the children through untouched; callers keep their own wrapper.
  if (!enabled) return <>{children}</>
  return (
    <div className="w-full" {...attrs} {...(Object.keys(attrs).length > 0 ? { 'data-read-tint-layer': 'over', 'data-read-tint-bare': '' } : {})}>
      {children}
    </div>
  )
}
