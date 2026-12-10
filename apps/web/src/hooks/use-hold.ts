import { useEffect, useRef, type MouseEvent, type PointerEvent } from 'react'

const HOLD_MS = 500
/** A finger that travels this far is scrolling, not holding. */
const SLOP = 10

/**
 * Press-and-hold handlers for a link or row: spread the result on the element.
 * A right click or the menu key counts as a hold. Without `onHold` there is
 * nothing to spread.
 */
export function useHold(onHold: (() => void) | undefined) {
  const hold = useRef<{ timer: number; x: number; y: number } | null>(null)
  // The click that ends a hold must not also open the card.
  const held = useRef(false)

  const cancel = (): void => {
    if (hold.current) window.clearTimeout(hold.current.timer)
    hold.current = null
  }
  useEffect(() => cancel, [])
  // The click a hold leaves behind arrives right after the finger lifts, or
  // never (Android, or lifting off the card); the mark must not outlive it
  // and swallow a later tap or the Enter key.
  const release = (): void => {
    cancel()
    if (held.current) window.setTimeout(() => (held.current = false), 80)
  }

  if (!onHold) return undefined
  return {
    onPointerDown: (event: PointerEvent) => {
      if (event.isPrimary === false || (event.pointerType === 'mouse' && event.button !== 0)) return
      cancel()
      held.current = false
      const timer = window.setTimeout(() => {
        hold.current = null
        held.current = true
        onHold()
      }, HOLD_MS)
      hold.current = { timer, x: event.clientX, y: event.clientY }
    },
    onPointerMove: (event: PointerEvent) => {
      const start = hold.current
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > SLOP) cancel()
    },
    onPointerUp: release,
    onPointerCancel: release,
    onPointerLeave: release,
    // Android raises the link menu at the moment the hold lands; a right
    // click or the menu key is a hold of its own.
    onContextMenu: (event: MouseEvent) => {
      event.preventDefault()
      if (held.current) return
      // A touch hold cut short by the menu still ends in a click on some hosts.
      if (hold.current) held.current = true
      cancel()
      onHold()
    },
    onClick: (event: MouseEvent) => {
      if (!held.current) return
      held.current = false
      event.preventDefault()
    },
  }
}
