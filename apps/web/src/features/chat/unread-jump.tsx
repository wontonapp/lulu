import { ChevronUp } from '@/components/icons'
import { useCallback, useEffect, useState, type RefObject } from 'react'

import { cn } from '@/lib/utils'

interface UnreadJumpOptions {
  /** Messages from someone else since the conversation was opened. */
  count: number
  /** `data-unread-anchor` value on the first unread item; null when none. */
  anchorId: string | null
  /** The scrolling message list. */
  viewport: RefObject<HTMLElement | null>
  /** Pull older pages until the anchor is rendered. Rejects when loading fails. */
  loadAnchor: () => Promise<void>
}

/**
 * Jumping back to the first unread item. The marker stays for the rest of the
 * visit; the pill returns whenever that item is scrolled off screen again.
 */
export function useUnreadJump({ count, anchorId, viewport, loadAnchor }: UnreadJumpOptions) {
  const [marked, setMarked] = useState(false)
  const [onScreen, setOnScreen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)
  const [version, setVersion] = useState(0)

  const find = useCallback((): HTMLElement | null => {
    const root = viewport.current
    if (!root || !anchorId) return null
    return Array.from(root.querySelectorAll<HTMLElement>('[data-unread-anchor]')).find((node) => node.dataset.unreadAnchor === anchorId) ?? null
  }, [anchorId, viewport])

  useEffect(() => {
    setMarked(false)
    setError(false)
  }, [anchorId])

  useEffect(() => {
    const root = viewport.current
    const node = find()
    if (!root || !node || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1]
      if (entry) setOnScreen(entry.isIntersecting)
    }, { root })
    observer.observe(node)
    return () => observer.disconnect()
  }, [find, viewport, count, version])

  const reveal = useCallback(async () => {
    if (!anchorId || loading) return
    setLoading(true)
    setError(false)
    try {
      if (!find()) {
        await loadAnchor()
        // Let the loaded page paint before looking for the anchor.
        await new Promise((resolve) => requestAnimationFrame(resolve))
      }
      const node = find()
      if (!node) throw new Error('未读消息没加载出来')
      setMarked(true)
      setVersion((value) => value + 1)
      await new Promise((resolve) => requestAnimationFrame(resolve))
      node.scrollIntoView({ behavior: 'smooth', block: 'start' })
    } catch {
      setError(true)
    } finally {
      setLoading(false)
    }
  }, [anchorId, find, loadAnchor, loading])

  return {
    marked,
    visible: count > 0 && !onScreen,
    loading,
    error,
    reveal,
  }
}

export function UnreadCapsule({
  count,
  loading,
  error,
  onReveal,
}: {
  count: number
  loading: boolean
  error: boolean
  onReveal: () => void
}) {
  if (error) {
    return (
      <div className="pointer-events-auto flex items-center gap-1.5 rounded-full border bg-popover py-1 pr-1.5 pl-2.5 text-[11px] shadow-sm">
        未读没加载出来
        <button type="button" className="rounded-full px-1.5 py-0.5 text-foreground hover:bg-accent" onClick={onReveal}>
          重试
        </button>
      </div>
    )
  }
  return (
    <button
      type="button"
      className={cn(
        'pointer-events-auto flex items-center gap-1 rounded-full border bg-popover px-2.5 py-1 text-[11px] whitespace-nowrap shadow-sm',
        loading && 'text-muted-foreground',
      )}
      onClick={onReveal}
      disabled={loading}
      aria-label={`跳到 ${count} 条未读`}
    >
      {loading ? '正在找未读' : `${count} 条未读`}
      <ChevronUp className="size-3" />
    </button>
  )
}

/** The line left above the first unread item for the rest of the visit. */
export function UnreadDivider() {
  return (
    <div className="my-3 flex items-center gap-3 text-[11px] text-muted-foreground" data-unread-divider>
      <span className="h-px flex-1 bg-border" />
      <span>以下是新消息</span>
      <span className="h-px flex-1 bg-border" />
    </div>
  )
}
