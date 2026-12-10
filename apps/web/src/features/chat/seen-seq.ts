import { useEffect, useRef, type RefObject } from 'react'

import { marginOf, scrollerOf, usePageScroll } from '@/features/shell/scroller'
import { useCacheVerified } from '@/lib/query-cache'

/**
 * Calls back with the highest `data-seq` that is actually on screen. Only
 * what the reader can see gets confirmed; a refetch in a background tab or a
 * reconnect cannot mark the whole conversation read.
 */
export function useSeenSeq(viewport: RefObject<HTMLElement | null>, onSeen: (seq: number) => void, enabled = true) {
  const callback = useRef(onSeen)
  callback.current = onSeen
  // Restored cache sits still until /me says whose it is; confirming before that
  // would use the previous account's cursor.
  const verified = useCacheVerified()
  const page = usePageScroll()
  useEffect(() => {
    const root = viewport.current
    if (!root || !enabled || !verified || typeof IntersectionObserver === 'undefined') return
    const visible = new Set<Element>()
    let timer = 0
    const flush = (): void => {
      timer = 0
      // A hidden tab still paints new rows at the bottom; wait until the reader
      // can actually see them.
      if (document.visibilityState !== 'visible') return
      let top = 0
      for (const node of visible) {
        if (!node.isConnected) {
          visible.delete(node)
          continue
        }
        const seq = Number((node as HTMLElement).dataset.seq)
        if (Number.isFinite(seq)) top = Math.max(top, seq)
      }
      if (top > 0) callback.current(top)
    }
    const queue = (): void => {
      // Trailing edge: keep moving the quiet period while entries keep changing.
      if (timer) window.clearTimeout(timer)
      timer = window.setTimeout(flush, 350)
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && (entry.intersectionRect?.height ?? 1) > 0) visible.add(entry.target)
          else visible.delete(entry.target)
        }
        queue()
      },
      { root: scrollerOf(root).root, threshold: 0, rootMargin: marginOf(scrollerOf(root), 0, 2) },
    )
    const watch = (node: Element): void => {
      for (const inner of node.querySelectorAll('[data-seq]')) observer.observe(inner)
    }
    const shown = (): void => {
      if (document.visibilityState === 'visible') flush()
    }
    watch(root)
    document.addEventListener('visibilitychange', shown)
    const mutations = new MutationObserver((records) => {
      // Only what arrived: observing again what is already watched is wasted work on every streamed chunk.
      for (const record of records) {
        const target = record.target as Element
        if (record.type === 'attributes') {
          if (target.isConnected && target.hasAttribute('data-seq')) observer.observe(target)
          continue
        }
        for (const added of record.addedNodes) {
          if (!(added instanceof Element) || !added.isConnected) continue
          if (added.hasAttribute('data-seq')) observer.observe(added)
          watch(added)
        }
      }
      // data-seq climbs in place on the streaming round; observe() will not
      // fire again, so re-read the seq of nodes already in view.
      if (records.some((record) => record.type === 'attributes' && visible.has(record.target as Element))) queue()
    })
    mutations.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-seq'] })
    return () => {
      observer.disconnect()
      mutations.disconnect()
      document.removeEventListener('visibilitychange', shown)
      if (timer) window.clearTimeout(timer)
    }
  }, [enabled, verified, viewport, page])
}
