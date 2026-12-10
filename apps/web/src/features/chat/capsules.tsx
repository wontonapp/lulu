import { ArrowDown, AtSign } from '@/components/icons'
import { useCallback, useEffect, useRef, useState } from 'react'

import { scrollerOf } from '@/features/shell/scroller'

import { useUnreadJump } from './unread-jump'

import { cn } from '@/lib/utils'

/** Counts non-user items appended after the last seen tail item. */
export function useTailCount(ids: readonly string[], away: boolean, resetKey: string): number {
  const seen = useRef(new Set(ids))
  const lastId = useRef<string | null>(ids.at(-1) ?? null)
  const [count, setCount] = useState(0)
  useEffect(() => {
    seen.current = new Set(ids)
    lastId.current = ids.at(-1) ?? null
    setCount(0)
  }, [resetKey])
  useEffect(() => {
    const tail = lastId.current
    const finish = ids.at(-1) ?? null
    if (!away || tail === null || !ids.includes(tail)) {
      seen.current = new Set(ids)
      lastId.current = finish
      setCount(0)
      return
    }
    const at = ids.indexOf(tail)
    const fresh = ids.slice(at + 1).filter((id) => !seen.current.has(id))
    for (const id of ids.slice(0, at + 1)) seen.current.add(id)
    for (const id of fresh) seen.current.add(id)
    lastId.current = finish
    if (fresh.length > 0) setCount((value) => value + fresh.length)
  }, [away, ids])
  return count
}

export function NewMessagesCapsule({ count, onLatest }: { count: number; onLatest: () => void }) {
  return (
    <button
      type="button"
      data-new-capsule
      data-scroll-latest
      onClick={onLatest}
      className="pointer-events-auto relative flex min-h-9 items-center gap-1 rounded-full border border-info/40 bg-card px-3 text-xs whitespace-nowrap text-info shadow-sm transition-colors after:absolute after:-inset-1 hover:bg-info/10 dark:border-info/50 dark:bg-card/95"
    >
      {count} 条新消息
      <ArrowDown className="size-3.5" />
    </button>
  )
}

/** A one-shot jump to an unseen mention above the list. */
export function useMentionJump({
  ids,
  viewport,
  load,
  resetKey,
  onJump,
}: {
  ids: readonly string[]
  viewport: React.RefObject<HTMLElement | null>
  load: (id: string) => Promise<void>
  resetKey: string
  onJump?: () => void
}) {
  const seen = useRef(new Set<string>())
  const [anchor, setAnchor] = useState<string | null>(null)
  const [lineId, setLineId] = useState<string | null>(null)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    seen.current.clear()
    setLineId(null)
    setAnchor(null)
    setTick((value) => value + 1)
  }, [resetKey])

  useEffect(() => {
    setAnchor(ids.find((id) => !seen.current.has(id)) ?? null)
  }, [ids, tick])

  const loadAnchor = useCallback(async (): Promise<void> => {
    if (anchor) await load(anchor)
  }, [anchor, load])
  const landed = useCallback((id: string): void => {
    seen.current.add(id)
    setTick((value) => value + 1)
  }, [])
  const jump = useUnreadJump({ count: ids.length, anchorId: anchor, viewport, loadAnchor, onJump, anchorAttr: 'data-mention-anchor', dividerAttr: 'data-mention-line', onLanded: landed })

  useEffect(() => {
    if (jump.markedId) setLineId(jump.markedId)
  }, [jump.markedId])
  useEffect(() => {
    if (!jump.spent || !anchor) return
    const root = viewport.current
    const node = root ? Array.from(root.querySelectorAll<HTMLElement>('[data-mention-anchor]')).find((item) => item.dataset.mentionAnchor === anchor) : null
    if (!root || !node) return
    const box = node.getBoundingClientRect()
    const scroller = scrollerOf(root)
    const frame = scroller.frame()
    if (box.bottom <= frame.top || box.top >= frame.bottom - scroller.under()) return
    seen.current.add(anchor)
    setTick((value) => value + 1)
  }, [anchor, jump.spent, viewport])

  return { visible: anchor !== null && jump.visible, marked: lineId, loading: jump.loading, reveal: jump.reveal }
}

export function MentionCapsule({ loading, onReveal }: { loading: boolean; onReveal: () => void }) {
  return (
    <button
      type="button"
      data-mention-capsule
      disabled={loading}
      onClick={onReveal}
      className={cn('pointer-events-auto relative flex min-h-9 items-center gap-1 rounded-full border border-warn/40 bg-card px-3 text-xs whitespace-nowrap text-foreground shadow-sm transition-colors after:absolute after:-inset-1 hover:bg-warn/10 dark:bg-card/95', loading && 'opacity-70')}
    >
      <AtSign className="size-3.5" />
      有人@我
    </button>
  )
}

export function MentionLine({ id }: { id: string }) {
  return (
    <div data-mention-line={id} tabIndex={-1} className="my-3 flex items-center gap-3 text-[11px] text-warn outline-none">
      <span className="h-px flex-1 bg-warn/40" />
      <span>有人@我</span>
      <span className="h-px flex-1 bg-warn/40" />
    </div>
  )
}
