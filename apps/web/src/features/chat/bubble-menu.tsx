import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { createPortal, flushSync } from 'react-dom'

export interface BubbleAction {
  key: string
  label: string
  icon?: ReactNode
  run: () => void
}

interface Open {
  x: number
  y: number
  actions: BubbleAction[]
  /** Opened from the keyboard: focus goes to the first action and comes back on close. */
  keyboard: boolean
}

/** How long a finger rests before the menu opens. */
const PRESS_MS = 450
/** A finger that travels this far is scrolling, not pressing. */
const PRESS_SLOP = 10
/** A second right click this close to the first asks for the browser's own menu. */
const SAME_SPOT = 12

/** A context menu event this soon after a finger went down belongs to that finger. */
const TOUCH_WINDOW = 1500

// The right button went down on an open menu's spot: the context menu event
// that follows belongs to the browser, whichever bubble it lands on.
let passUntil = 0

export interface BubbleMenu {
  /** Spread on the bubble element. */
  bind: {
    tabIndex: -1
    onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void
    onContextMenu: (event: ReactMouseEvent<HTMLElement>) => void
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void
    onPointerUp: () => void
    onPointerCancel: () => void
    onClickCapture: (event: ReactMouseEvent<HTMLElement>) => void
  }
  node: ReactNode
}

/**
 * Our own menu on a bubble, on right click, long press or the keyboard's
 * menu key. `node` goes beside the bubble, not inside it: a portal still
 * bubbles React events to its parent, and the bubble's handlers are not for
 * the menu. The browser's menu stays reachable: a second right click on the
 * same spot closes ours and lets the browser's through, and so does a right
 * click while text is selected.
 */
export function useBubbleMenu(actionsFor: (target: Element) => BubbleAction[]): BubbleMenu {
  const [open, setOpen] = useState<Open | null>(null)
  const origin = useRef<HTMLElement | null>(null)
  const current = useRef<Open | null>(null)
  current.current = open
  const touchedAt = useRef(-Infinity)
  const press = useRef<{ timer: number; x: number; y: number } | null>(null)
  const swallowClick = useRef(false)
  const reset = useRef<number | undefined>(undefined)

  const close = useCallback((refocus = false) => {
    const was = current.current
    setOpen(null)
    // Back to the bubble without scrolling to its top: the reader may be at the foot of a long one.
    if (was && refocus) origin.current?.focus({ preventScroll: true })
  }, [])

  const show = useCallback(
    (x: number, y: number, target: Element, bubble: HTMLElement, keyboard: boolean): boolean => {
      const actions = actionsFor(target)
      if (actions.length === 0) return false
      origin.current = bubble
      setOpen({ x, y, actions, keyboard })
      return true
    },
    [actionsFor],
  )

  const endPress = (): void => {
    if (press.current) window.clearTimeout(press.current.timer)
    press.current = null
    // A reset left over from the last press must not clear this one's guard.
    window.clearTimeout(reset.current)
  }
  useEffect(() => endPress, [])
  const settle = (): void => {
    endPress()
    // A long press is often followed by no click at all; the guard must not
    // wait around for the next unrelated tap.
    reset.current = window.setTimeout(() => (swallowClick.current = false), 400)
  }

  const bind: BubbleMenu['bind'] = {
    tabIndex: -1,
    // macOS sends no context menu event for Shift+F10, so the keys are read here.
    onKeyDown: (event) => {
      if (event.target !== event.currentTarget || open) return
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
      const box = event.currentTarget.getBoundingClientRect()
      if (show(box.left + 16, box.top + 16, event.currentTarget, event.currentTarget, true)) event.preventDefault()
    },
    onContextMenu: (event) => {
      if (performance.now() - touchedAt.current < TOUCH_WINDOW) {
        // Android sends this about when our own timer fires. A phone has no
        // second click: the press always means our menu, opened once.
        event.preventDefault()
        endPress()
        if (!open && show(event.clientX, event.clientY, event.target as Element, event.currentTarget, false)) swallowClick.current = true
        return
      }
      if (open) {
        // The browser's own event for the key press that just opened ours.
        if (open.keyboard && event.button !== 2) event.preventDefault()
        return
      }
      if (performance.now() < passUntil) {
        passUntil = 0
        return
      }
      const selection = window.getSelection()
      if (selection && !selection.isCollapsed && selection.toString().trim() !== '') return
      // Ctrl+click on a Mac reports the left button.
      const keyboard = event.button !== 2 && !event.ctrlKey
      const box = event.currentTarget.getBoundingClientRect()
      const x = keyboard ? box.left + 16 : event.clientX
      const y = keyboard ? box.top + 16 : event.clientY
      if (show(x, y, event.target as Element, event.currentTarget, keyboard)) event.preventDefault()
    },
    onPointerDown: (event) => {
      swallowClick.current = false
      endPress()
      if (event.pointerType !== 'touch') {
        touchedAt.current = -Infinity
        return
      }
      touchedAt.current = performance.now()
      const { clientX: x, clientY: y, currentTarget: bubble } = event
      const target = event.target as Element
      const timer = window.setTimeout(() => {
        press.current = null
        if (show(x, y, target, bubble, false)) {
          swallowClick.current = true
          window.getSelection()?.removeAllRanges()
        }
      }, PRESS_MS)
      press.current = { timer, x, y }
    },
    onPointerMove: (event) => {
      const start = press.current
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > PRESS_SLOP) endPress()
    },
    onPointerUp: settle,
    onPointerCancel: settle,
    // Lifting the finger after a long press must not also open the link under it.
    onClickCapture: (event) => {
      if (!swallowClick.current) return
      swallowClick.current = false
      event.preventDefault()
      event.stopPropagation()
    },
  }

  return { bind, node: open ? <Menu open={open} onClose={close} /> : null }
}

function Menu({ open, onClose }: { open: Open; onClose: (refocus?: boolean) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState({ left: open.x, top: open.y })

  // Keep the whole menu on screen: flip above the pointer near the bottom edge.
  useLayoutEffect(() => {
    const node = box.current
    if (!node) return
    const { width, height } = node.getBoundingClientRect()
    const left = Math.max(8, Math.min(open.x, window.innerWidth - width - 8))
    const top = open.y + height + 8 > window.innerHeight ? Math.max(8, open.y - height) : open.y
    setAt({ left, top })
    const first = open.keyboard ? node.querySelector<HTMLElement>('[role="menuitem"]') : node
    first?.focus({ preventScroll: true })
  }, [open])

  useEffect(() => {
    const down = (event: PointerEvent): void => {
      const inside = box.current?.contains(event.target as Node) ?? false
      if (event.button === 2) {
        if (inside || Math.hypot(event.clientX - open.x, event.clientY - open.y) <= SAME_SPOT) passUntil = performance.now() + 800
        // Gone before the context menu event is aimed, so the browser's menu
        // is about what lies under the pointer and not about ours.
        flushSync(() => onClose())
        return
      }
      if (inside) return
      onClose()
      // The press that puts the menu away does nothing else, as with a system
      // menu: it must not also follow a link or unfold the message under it.
      let timer: number | undefined
      const eat = (click: MouseEvent): void => {
        click.preventDefault()
        click.stopPropagation()
        drop()
      }
      // A press that ended without a click (a scroll, a release outside the
      // window) leaves nothing to eat, and a click made from the keyboard
      // afterwards is not this press's.
      const soon = (): void => void (timer = window.setTimeout(drop, 300))
      const drop = (): void => {
        window.clearTimeout(timer)
        document.removeEventListener('click', eat, true)
        document.removeEventListener('pointerdown', drop, true)
        document.removeEventListener('keydown', drop, true)
        document.removeEventListener('pointerup', soon, true)
        document.removeEventListener('pointercancel', soon, true)
        window.removeEventListener('blur', drop)
      }
      document.addEventListener('click', eat, true)
      document.addEventListener('pointerdown', drop, true)
      document.addEventListener('keydown', drop, true)
      document.addEventListener('pointerup', soon, true)
      document.addEventListener('pointercancel', soon, true)
      window.addEventListener('blur', drop)
    }
    const key = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose(true)
      }
    }
    const away = (): void => onClose()
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('keydown', key, true)
    window.addEventListener('scroll', away, true)
    window.addEventListener('resize', away)
    window.addEventListener('blur', away)
    return () => {
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('keydown', key, true)
      window.removeEventListener('scroll', away, true)
      window.removeEventListener('resize', away)
      window.removeEventListener('blur', away)
    }
  }, [open, onClose])

  const move = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const items = [...(box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])]
    const here = items.indexOf(document.activeElement as HTMLElement)
    const go = (index: number): void => {
      event.preventDefault()
      items[(index + items.length) % items.length]?.focus()
    }
    if (event.key === 'ArrowDown') go(here + 1)
    else if (event.key === 'ArrowUp') go(here < 0 ? items.length - 1 : here - 1)
    else if (event.key === 'Home') go(0)
    else if (event.key === 'End') go(items.length - 1)
    else if (event.key === 'Tab') {
      event.preventDefault()
      onClose(true)
    }
  }

  return createPortal(
    <div
      ref={box}
      role="menu"
      aria-label="消息操作"
      tabIndex={-1}
      data-bubble-menu
      onKeyDown={move}
      onContextMenu={() => onClose()}
      style={{ left: at.left, top: at.top }}
      className="fixed z-50 min-w-[8rem] rounded-lg border bg-popover p-1 text-popover-foreground shadow-md outline-hidden"
    >
      {open.actions.map((action) => (
        <button
          key={action.key}
          type="button"
          role="menuitem"
          tabIndex={-1}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-hidden select-none hover:bg-accent focus:bg-accent [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
          onClick={() => {
            onClose(true)
            action.run()
          }}
        >
          {action.icon}
          {action.label}
        </button>
      ))}
    </div>,
    document.body,
  )
}
