export const BOTTOM_THRESHOLD = 32

export interface ScrollMetrics {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}

export interface ScrollFollowState {
  following: boolean
  lastScrollTop: number
  lastScrollHeight: number
  lastClientHeight: number
}

export const INITIAL_FOLLOW_STATE: ScrollFollowState = {
  following: true,
  lastScrollTop: 0,
  lastScrollHeight: 0,
  lastClientHeight: 0,
}

export function readScrollMetrics(node: Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'>): ScrollMetrics {
  return {
    scrollTop: node.scrollTop,
    scrollHeight: node.scrollHeight,
    clientHeight: node.clientHeight,
  }
}

export function distanceFromBottom(metrics: ScrollMetrics): number {
  return Math.max(0, metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight)
}

export function isNearBottom(metrics: ScrollMetrics, threshold = BOTTOM_THRESHOLD): boolean {
  return distanceFromBottom(metrics) <= threshold
}

export function isScrollable(metrics: ScrollMetrics, threshold = BOTTOM_THRESHOLD): boolean {
  return metrics.scrollHeight - metrics.clientHeight > threshold
}

export function syncFollowAtBottom(metrics: ScrollMetrics): ScrollFollowState {
  return {
    following: true,
    lastScrollTop: metrics.scrollTop,
    lastScrollHeight: metrics.scrollHeight,
    lastClientHeight: metrics.clientHeight,
  }
}

export function syncFollowAfterLayout(state: ScrollFollowState, metrics: ScrollMetrics): ScrollFollowState {
  return {
    following: state.following,
    lastScrollTop: metrics.scrollTop,
    lastScrollHeight: metrics.scrollHeight,
    lastClientHeight: metrics.clientHeight,
  }
}

/**
 * Derive the next follow state after a scroll event.
 * Keeps following when already at bottom and content grows or viewport shrinks
 * without the reader scrolling upward; stops immediately when the reader
 * scrolls upward away from the very bottom (even within `threshold`), and
 * resumes once scrolled back down within `threshold` or back at the bottom.
 */
export function nextFollowOnScroll(
  state: ScrollFollowState,
  metrics: ScrollMetrics,
  threshold = BOTTOM_THRESHOLD,
): ScrollFollowState {
  const dist = distanceFromBottom(metrics)
  const near = dist <= threshold
  const atBottom = dist <= 1
  const hasBaseline = state.lastScrollHeight > 0 && state.lastClientHeight > 0
  const layoutShifted =
    hasBaseline && (metrics.scrollHeight > state.lastScrollHeight || metrics.clientHeight < state.lastClientHeight)
  const scrolledUp = hasBaseline && metrics.scrollTop < state.lastScrollTop
  const scrolledDown = hasBaseline && metrics.scrollTop > state.lastScrollTop
  const userScrolledUp = scrolledUp && !atBottom

  let following: boolean
  if (userScrolledUp) {
    following = false
  } else if (atBottom) {
    // A list that grew taller (the keyboard closing) can leave a reader who
    // was a little way up sitting on the last line; only their own scroll
    // down takes them back to following.
    following = state.following || !hasBaseline || scrolledDown
  } else if (state.following) {
    following = near || layoutShifted
  } else {
    following = near && (!hasBaseline || scrolledDown)
  }

  return {
    following,
    lastScrollTop: metrics.scrollTop,
    lastScrollHeight: metrics.scrollHeight,
    lastClientHeight: metrics.clientHeight,
  }
}

export function shouldFollowContent(
  state: Pick<ScrollFollowState, 'following'>,
  options: { force?: boolean; suppressed?: boolean } = {},
): boolean {
  if (options.force) return true
  if (options.suppressed) return false
  return state.following
}

export function shouldShowScrollButton(
  state: Pick<ScrollFollowState, 'following'>,
  metrics: ScrollMetrics,
  threshold = BOTTOM_THRESHOLD,
): boolean {
  return !state.following && isScrollable(metrics, threshold) && !isNearBottom(metrics, threshold)
}
