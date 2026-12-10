import { useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { flushSync } from 'react-dom'

import { ChevronDown, ChevronUp } from '@/components/icons'
import { scrollerOf } from '@/features/shell/scroller'
import { cn } from '@/lib/utils'

/** Shown height of a folded message. */
const FOLD_AT = 420
/** A message only a little taller is shown whole: unfolding it would reveal next to nothing. */
const SLACK = 120
/** Room the floating header takes at the top of the main conversation. */
const HEADROOM = 104

const SCROLLER = '[data-conversation], [data-dm-thread], [data-group-thread]'
/** Things in a message that answer a click themselves. */
const OWN_CLICK = 'a, button, img, video, audio, input, textarea, select, summary, label, [role="button"]'

function selecting(): boolean {
  const selection = window.getSelection()
  return selection !== null && !selection.isCollapsed && selection.toString().trim() !== ''
}

/**
 * A long message shows its opening and fades out. Folded, the whole bubble
 * opens it; open, only the bar at the bottom folds it again, so reading and
 * selecting text never folds it by accident. The message itself stays plain
 * content: the two chevrons are the buttons. Open is not remembered: coming
 * back to the page folds it again. `hold` keeps a message whole while it is
 * still being written. Goes inside the bubble, around its content.
 */
export function FoldLong({ hold = false, className, children }: { hold?: boolean; className?: string; children: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const [long, setLong] = useState(false)
  const [open, setOpen] = useState(false)
  // A click on selected text clears the selection before the click arrives.
  const selected = useRef(false)

  useLayoutEffect(() => {
    const node = frame.current
    if (!node) return
    const measure = (): void => setLong(node.scrollHeight > FOLD_AT + SLACK)
    measure()
    if (typeof ResizeObserver === 'undefined' || !body.current) return
    // Pictures and late fonts change the height after the first layout.
    const watch = new ResizeObserver(measure)
    watch.observe(body.current)
    return () => watch.disconnect()
  }, [])

  // The message grows and shrinks from its own top edge. Left alone, a list
  // resting on its bottom edge keeps the bottom still instead, and the whole
  // conversation appears to slide up behind the message. Nothing is animated:
  // a height that eases while the scroll position is corrected would wobble.
  const toggle = (): void => {
    const node = frame.current
    const list = node?.closest<HTMLElement>(SCROLLER)
    if (!node || !list) {
      setOpen((value) => !value)
      return
    }
    const scroller = scrollerOf(list)
    const before = node.getBoundingClientRect().top
    flushSync(() => setOpen((value) => !value))
    scroller.scrollTop += node.getBoundingClientRect().top - before
    if (!open) return
    // Folding from deep inside a long message would leave it above the screen.
    const headroom = list.matches('[data-conversation]') ? HEADROOM : 8
    const hidden = scroller.frame().top + headroom - node.getBoundingClientRect().top
    if (hidden > 0) scroller.scrollTop -= hidden
  }

  const foldable = long && !hold
  // `min-w-36` below: a tall, very narrow message would put the chevron under the stamp.
  const folded = foldable && !open

  const openFromBody = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if (event.defaultPrevented || selected.current || selecting()) return
    if ((event.target as Element).closest(OWN_CLICK)) return
    toggle()
  }

  return (
    <div
      className={cn('min-w-0', folded && 'fold-shut', className)}
      {...(folded ? { onPointerDown: () => (selected.current = selecting()), onClick: openFromBody } : {})}
    >
      <div ref={frame} data-folded={folded ? '1' : undefined} className={cn('min-w-0', foldable && 'min-w-36', folded && 'fold-long overflow-hidden')} style={folded ? { maxHeight: FOLD_AT } : undefined}>
        <div ref={body}>{children}</div>
      </div>
      {foldable && (
        <button type="button" aria-expanded={open} aria-label={open ? '收起' : '展开'} className={open ? 'fold-bar' : 'fold-mark'} onClick={toggle}>
          {open ? <ChevronUp /> : <ChevronDown />}
        </button>
      )}
    </div>
  )
}
