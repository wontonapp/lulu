/**
 * Radix measures collisions in plain pixels and cannot read env(); a probe
 * lets the browser resolve the notch insets. The answer is measured once, and
 * again only after the window changed size or turned; the probe is taken out of
 * the page right away. Without a notch (or without env()) the insets are 0.
 */
export type CollisionPadding = { top: number; bottom: number; left: number; right: number }

const GAP = 8
let cached: CollisionPadding | null = null

if (typeof window !== 'undefined') {
  for (const type of ['resize', 'orientationchange']) window.addEventListener(type, () => { cached = null })
}

function measure(): CollisionPadding {
  let top = 0
  let bottom = 0
  if (typeof document !== 'undefined' && document.body) {
    const probe = document.createElement('div')
    probe.setAttribute('aria-hidden', 'true')
    probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)'
    document.body.append(probe)
    const style = getComputedStyle(probe)
    top = Number.parseFloat(style.paddingTop) || 0
    bottom = Number.parseFloat(style.paddingBottom) || 0
    probe.remove()
  }
  return { top: GAP + top, bottom: GAP + bottom, left: GAP, right: GAP }
}

/** `collisionPadding` for a Radix popper: keeps a floating layer out from under the status bar and over the home bar. */
export function safeCollisionPadding(): CollisionPadding {
  cached ??= measure()
  return cached
}
