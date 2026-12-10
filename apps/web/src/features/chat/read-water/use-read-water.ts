import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'

import { marginOf, scrollerOf, usePageScroll } from '@/features/shell/scroller'
import { isReducedMotion } from '@/lib/motion'
import { useCacheVerified } from '@/lib/query-cache'

import { tintFizz } from './tint'

/** Half a bubble stays in view this long before the water starts to fall. */
const READ_TINT_DWELL_MS = 800
/** Pixels per second the surface falls; a taller bubble therefore lasts longer. */
const READ_TINT_PX_PER_SECOND = 12
/** Reduced motion: a plain fade of the wash instead of the water. */
const READ_TINT_FADE_MS = 2_500

const UNKNOWN = Number.MAX_SAFE_INTEGER
/** A very short one-liner still needs long enough to notice. */
const MIN_DRAIN_MS = 400

let gradientId = 0

/** Small stable number for wave phase and bubble stagger. */
const stagger = (key: string): number => {
  let hash = 7
  for (let index = 0; index < key.length; index += 1) hash = (hash * 31 + key.charCodeAt(index)) % 997
  return hash
}

/**
 * The water body: two seamless wave sheets in the same gradient of the tint,
 * micro-bubbles inside, all inside the clip that follows the bubble shape.
 * The viewBox height matches the bubble so the wave amplitude stays in pixels.
 */
const waterMarkup = (height: number): string => {
  const bottom = Math.round(height) + 28
  const gradient = `read-water-${++gradientId}`
  const crest = 'M0 9 Q50 12.2 100 9 T200 9 T300 9 T400 9'
  return `
    <span class="water-stage">
      <svg class="water-wave water-wave-back" viewBox="0 0 400 ${bottom}" preserveAspectRatio="none">
        <path d="M0 9 Q50 5.6 100 9 T200 9 T300 9 T400 9 L400 ${bottom} L0 ${bottom} Z" />
      </svg>
      <svg class="water-wave water-wave-front" viewBox="0 0 400 ${bottom}" preserveAspectRatio="none">
        <defs>
          <linearGradient id="${gradient}" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" class="water-stop-top" />
            <stop offset="45%" class="water-stop-mid" />
            <stop offset="100%" class="water-stop-bot" />
          </linearGradient>
        </defs>
        <path fill="url(#${gradient})" d="${crest} L400 ${bottom} L0 ${bottom} Z" />
        <path class="water-meniscus" stroke-width="1.25" vector-effect="non-scaling-stroke" d="${crest}" />
      </svg>
      <span class="water-bubbles"></span>
    </span>`
}

/**
 * The read boundary as it was when the chat opened: a message with a higher
 * seq is unread. `firstUnreadSeq` wins as soon as it lands; otherwise
 * everything above the last message at mount is new. Once known it stays put
 * for the visit, so a drain does not re-arm what it just marked read.
 * `ready` is false while the chat's first page is still loading, so an empty
 * list is not mistaken for a finished one.
 */
export function useReadTintBoundary(firstUnreadSeq: number | null | undefined, maxSeq: number, ready: boolean, resetKey: string, enabled = true): number {
  const [state, setState] = useState<{ key: string; value: number | null }>({ key: resetKey, value: null })
  if (state.key !== resetKey) setState({ key: resetKey, value: null })
  useLayoutEffect(() => {
    if (!enabled) return
    if (firstUnreadSeq != null) {
      setState((current) =>
        current.key === resetKey && current.value === firstUnreadSeq - 1 ? current : { key: resetKey, value: firstUnreadSeq - 1 },
      )
      return
    }
    if (!ready) return
    // An empty chat resolves to 0: the next message to arrive is unread.
    setState((current) => (current.key === resetKey && current.value !== null ? current : { key: resetKey, value: maxSeq }))
  }, [firstUnreadSeq, maxSeq, ready, resetKey, enabled])
  return state.key === resetKey && state.value !== null ? state.value : UNKNOWN
}

interface WaterState {
  /** Bubble keys whose water already emptied this visit. */
  finished: Set<string>
  /** Bubbles currently draining or fading. */
  running: Set<HTMLElement>
  /** Keys that have ever been on screen: they drain to the end on their own. */
  seen: Set<string>
  /** Bubble to its water layer. */
  water: Map<HTMLElement, HTMLElement>
  /** Unfinished bubbles per seq; a seq leaves the map when its last one empties. */
  pending: Map<number, number>
  /** Highest seq handed to `onSeen`. */
  confirmed: number
  /** Highest seq with every bubble finished. */
  emptied: number
  /** The first unread item is rendered, so no unread item above is missing. */
  loaded: boolean
  /** Chat the refs belong to. */
  reset: string
}

const stateFrom = (resetKey: string): WaterState => ({
  finished: new Set(),
  running: new Set(),
  seen: new Set(),
  water: new Map(),
  pending: new Map(),
  confirmed: -1,
  emptied: 0,
  loaded: false,
  reset: resetKey,
})

/**
 * The unread wash inside a bubble is water: once a bubble has been on screen
 * it falls at `READ_TINT_PX_PER_SECOND` until it is empty; leaving the screen
 * finishes it at once, leaving the tab (background) holds it paused. Bubbles
 * never on screen keep their wash. Only tinted bubbles are observed; the water
 * is plain DOM and CSS, with no per-frame script.
 *
 * `onSeen` gets a contiguous watermark: a seq is reported only once every
 * bubble at or below it has emptied, so time away from the top of the unread
 * range cannot mark messages that were never on screen.
 */
export function useReadTint(
  viewport: RefObject<HTMLElement | null>,
  boundary: number,
  firstUnreadSeq: number | null | undefined,
  onSeen: ((seq: number) => void) | undefined,
  enabled: boolean,
  resetKey: string,
): void {
  const callback = useRef(onSeen)
  callback.current = onSeen
  const boundaryRef = useRef(boundary)
  boundaryRef.current = boundary
  const firstUnreadRef = useRef(firstUnreadSeq)
  firstUnreadRef.current = firstUnreadSeq
  const ref = useRef<WaterState>(stateFrom(resetKey))
  const page = usePageScroll()

  // Turning the switch off must leave no water behind, even without a remount.
  useEffect(() => {
    if (enabled) return
    const root = viewport.current
    ref.current = stateFrom(resetKey)
    if (!root) return
    for (const clip of root.querySelectorAll('.bubble-water-clip')) clip.remove()
    for (const node of root.querySelectorAll<HTMLElement>('[data-read-tint], [data-read-tint-fizz], [data-read-tint-paused]')) {
      for (const attr of ['data-read-tint', 'data-read-tint-draining', 'data-read-tint-fading', 'data-read-tint-paused', 'data-read-tint-fizz']) node.removeAttribute(attr)
      node.style.removeProperty('--read-drain-ms')
    }
  }, [enabled, resetKey, viewport])

  useEffect(() => {
    const root = viewport.current
    if (!root || !enabled || typeof IntersectionObserver === 'undefined') return

    const timers = new Map<HTMLElement, number>()
    const stops = new Map<HTMLElement, number>()
    const fades = new Map<HTMLElement, number>()
    const visible = new Set<HTMLElement>()

    const onScreen = (): boolean => document.visibilityState === 'visible'
    const seqOf = (node: HTMLElement): number => Number(node.dataset.tintSeq)

    const clearStop = (node: HTMLElement): void => {
      const stop = stops.get(node)
      if (stop !== undefined) {
        window.clearTimeout(stop)
        stops.delete(node)
      }
    }

    const stopFor = (node: HTMLElement, ms: number): void => {
      clearStop(node)
      // The event finishes it; this only unsticks a run whose animation never reports.
      stops.set(node, window.setTimeout(() => finish(node), Math.max(300, ms) + 400))
    }

    const stopFade = (node: HTMLElement, ms: number): void => {
      clearStop(node)
      stops.set(node, window.setTimeout(() => finish(node), Math.max(0, ms) + 200))
    }

    const left = (node: HTMLElement): number => {
      const clip = water.water.get(node)
      const stage = clip?.querySelector<HTMLElement>('.water-stage')
      const span = Number.parseFloat(node.style.getPropertyValue('--read-drain-ms')) || 0
      const height = node.getBoundingClientRect().height || 1
      if (!stage) return span
      // The surface starts 10px above the bubble, so the whole travel is +10.
      const moved = new DOMMatrixReadOnly(getComputedStyle(stage).transform).m42
      return Math.max(0, span * (1 - (moved + 10) / (height + 10)))
    }

    const fadeLeft = (node: HTMLElement): number => {
      const spent = node.getAnimations?.().find((animation) => (animation as CSSAnimation).animationName === 'read-tint-fade')?.currentTime
      return Math.max(0, READ_TINT_FADE_MS - Number(spent ?? 0))
    }
    if (ref.current.reset !== resetKey) ref.current = stateFrom(resetKey)
    const water = ref.current
    if (boundaryRef.current !== UNKNOWN) {
      water.confirmed = water.confirmed < 0 ? boundaryRef.current : Math.min(water.confirmed, boundaryRef.current)
    }
    const report = (): void => {
      if (firstUnreadRef.current == null) water.loaded = true
      if (!water.loaded && root.querySelector('[data-unread-anchor]')) water.loaded = true
      const keys = [...water.pending.keys()]
      let candidate = keys.length ? Math.min(...keys) - 1 : water.emptied
      if (!water.loaded) candidate = Math.min(candidate, boundaryRef.current)
      if (candidate <= water.confirmed) return
      water.confirmed = candidate
      callback.current?.(candidate)
    }

    const finish = (node: HTMLElement): void => {
      const key = node.dataset.tintKey
      const seq = seqOf(node)
      if (!key || water.finished.has(key) || !node.hasAttribute('data-read-tint')) return
      clearStop(node)
      fades.delete(node)
      water.finished.add(key)
      water.seen.delete(key)
      if (Number.isFinite(seq) && seq > 0) {
        const count = water.pending.get(seq)
        if (count !== undefined) {
          if (count <= 1) water.pending.delete(seq)
          else water.pending.set(seq, count - 1)
        }
        water.emptied = Math.max(water.emptied, seq)
      }
      node.removeAttribute('data-read-tint')
      node.removeAttribute('data-read-tint-draining')
      node.removeAttribute('data-read-tint-fading')
      node.removeAttribute('data-read-tint-paused')
      node.removeAttribute('data-read-tint-fizz')
      node.style.removeProperty('--read-drain-ms')
      water.water.get(node)?.remove()
      water.water.delete(node)
      water.running.delete(node)
      visible.delete(node)
      observer.unobserve(node)
      report()
    }

    const pause = (node: HTMLElement): void => {
      if (!water.running.has(node) || node.hasAttribute('data-read-tint-paused')) return
      node.setAttribute('data-read-tint-paused', '')
      clearStop(node)
      // A fade has no stopped animation to read back, so keep its remainder.
      if (node.hasAttribute('data-read-tint-fading')) fades.set(node, fadeLeft(node))
    }

    const resume = (node: HTMLElement): void => {
      const paused = node.hasAttribute('data-read-tint-paused')
      node.removeAttribute('data-read-tint-paused')
      if (!paused) return
      const fade = fades.get(node)
      fades.delete(node)
      if (fade !== undefined) stopFade(node, fade)
      else if (node.hasAttribute('data-read-tint-draining')) stopFor(node, left(node))
    }

    const start = (node: HTMLElement): void => {
      const key = node.dataset.tintKey
      if (!key || water.finished.has(key)) return
      if (node.hasAttribute('data-read-tint-draining') || node.hasAttribute('data-read-tint-fading')) return
      water.running.add(node)
      if (isReducedMotion()) {
        node.setAttribute('data-read-tint-fading', '')
        stopFade(node, READ_TINT_FADE_MS)
      } else {
        const height = node.getBoundingClientRect().height
        const span = Math.max(MIN_DRAIN_MS, ((height + 10) / READ_TINT_PX_PER_SECOND) * 1000)
        const phase = stagger(key)
        const clip = document.createElement('span')
        clip.className = 'bubble-water-clip'
        clip.setAttribute('aria-hidden', 'true')
        clip.innerHTML = waterMarkup(height)
        node.append(clip)
        water.water.set(node, clip)
        clip.style.setProperty('--wave-back-delay', `${-(3.9 + (phase % 5) * 1.4)}s`)
        clip.style.setProperty('--wave-front-delay', `${-(0.8 + (phase % 5) * 0.9)}s`)
        clip.style.setProperty('--bubble-delay', `${-((phase % 9) * 0.21)}s`)
        clip.style.setProperty('--bubble-delay-2', `${-((phase % 7) * 0.19)}s`)
        node.style.setProperty('--read-drain-ms', `${Math.round(span)}ms`)
        node.setAttribute('data-read-tint-draining', '')
        stopFor(node, span)
      }
    }

    const arm = (node: HTMLElement): void => {
      const key = node.dataset.tintKey
      if (!key || water.finished.has(key) || timers.has(node) || !onScreen()) return
      if (node.hasAttribute('data-read-tint-draining') || node.hasAttribute('data-read-tint-fading')) return
      timers.set(
        node,
        window.setTimeout(() => {
          timers.delete(node)
          start(node)
        }, READ_TINT_DWELL_MS),
      )
    }

    const disarm = (node: HTMLElement): void => {
      const timer = timers.get(node)
      if (timer !== undefined) {
        window.clearTimeout(timer)
        timers.delete(node)
      }
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const node = entry.target as HTMLElement
          const key = node.dataset.tintKey ?? ''
          if (!entry.isIntersecting) {
            visible.delete(node)
            disarm(node)
            // Seen once means read: leaving the screen finishes it at once.
            if (water.seen.has(key)) finish(node)
            continue
          }
          visible.add(node)
          if (onScreen()) water.seen.add(key)
          arm(node)
        }
      },
      { root: scrollerOf(root).root, threshold: 0, rootMargin: marginOf(scrollerOf(root)) },
    )

    const stamp = (node: HTMLElement): void => {
      const key = node.dataset.tintKey
      const seq = seqOf(node)
      if (!key || !Number.isFinite(seq) || seq <= boundaryRef.current) return
      if (water.finished.has(key) || node.hasAttribute('data-read-tint')) return
      if (tintFizz(seq)) node.setAttribute('data-read-tint-fizz', '')
      node.setAttribute('data-read-tint', node.dataset.tintHue ?? 'person')
      water.pending.set(seq, (water.pending.get(seq) ?? 0) + 1)
      observer.observe(node)
    }

    const scan = (node: Node): void => {
      if (!(node instanceof HTMLElement)) return
      stamp(node)
      for (const child of node.querySelectorAll<HTMLElement>('[data-tint-key]')) stamp(child)
    }

    scan(root)
    // Tints survive an effect rerun (a boundary that landed late); adopt the
    // ones already on their way instead of leaving them without pause or timer.
    for (const node of root.querySelectorAll<HTMLElement>('[data-read-tint]')) {
      const clip = node.querySelector<HTMLElement>('.bubble-water-clip')
      if (clip) water.water.set(node, clip)
      const key = node.dataset.tintKey ?? ''
      if (node.hasAttribute('data-read-tint-draining') || node.hasAttribute('data-read-tint-fading')) {
        water.running.add(node)
        const span = Number.parseFloat(node.style.getPropertyValue('--read-drain-ms')) || 0
        if (node.hasAttribute('data-read-tint-paused')) {
          if (document.visibilityState === 'visible') resume(node)
        } else if (node.hasAttribute('data-read-tint-fading')) stopFade(node, READ_TINT_FADE_MS)
        else stopFor(node, span)
      } else if (water.seen.has(key)) arm(node)
      observer.observe(node)
    }

    const ended = (event: AnimationEvent): void => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (event.animationName === 'read-tint-fade') {
        const node = target.closest<HTMLElement>('[data-read-tint]')
        if (node) finish(node)
        return
      }
      if (event.animationName !== 'read-water-drain') return
      const node = target.closest<HTMLElement>('[data-read-tint]')
      if (node) finish(node)
    }
    root.addEventListener('animationend', ended)

    const mutations = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === 'attributes') {
          stamp(record.target as HTMLElement)
          continue
        }
        for (const node of record.addedNodes) scan(node)
      }
    })
    mutations.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-tint-seq', 'data-tint-key'] })

    const visibility = (): void => {
      if (document.visibilityState === 'visible') {
        for (const node of visible) {
          water.seen.add(node.dataset.tintKey ?? '')
          if (node.hasAttribute('data-read-tint-paused')) resume(node)
          else arm(node)
        }
        return
      }
      // Away but not scrolled away: hold the bubbles where they are.
      for (const node of visible) if (water.seen.has(node.dataset.tintKey ?? '')) pause(node)
      for (const node of timers.keys()) disarm(node)
    }
    document.addEventListener('visibilitychange', visibility)

    return () => {
      observer.disconnect()
      mutations.disconnect()
      root.removeEventListener('animationend', ended)
      document.removeEventListener('visibilitychange', visibility)
      for (const timer of timers.values()) window.clearTimeout(timer)
      for (const stop of stops.values()) window.clearTimeout(stop)
    }
  }, [boundary, enabled, resetKey, viewport, page])
}

/**
 * Everything a chat needs for unread water: call once with the scroll root and
 * the chat's unread data. Returns the boundary the bubbles are compared with.
 */
export function useReadWater(
  viewport: RefObject<HTMLElement | null>,
  firstUnreadSeq: number | null | undefined,
  ready: boolean,
  maxSeq: number,
  resetKey: string,
  enabled: boolean,
  onSeen: ((seq: number) => void) | undefined,
): number {
  const verified = useCacheVerified()
  const active = enabled && verified
  const boundary = useReadTintBoundary(firstUnreadSeq, maxSeq, ready, resetKey, active)
  useReadTint(viewport, boundary, firstUnreadSeq, onSeen, active, resetKey)
  return boundary
}
