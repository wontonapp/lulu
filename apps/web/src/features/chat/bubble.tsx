import { useCallback, useLayoutEffect, useRef, type HTMLAttributes, type ReactNode } from 'react'
import { toast } from 'sonner'

import { Check, CheckCheck, Clock, Copy } from '@/components/icons'
import { copyText } from '@/lib/clipboard'
import { cn } from '@/lib/utils'

import { useBubbleMenu, type BubbleAction } from './bubble-menu'

/** Where the reader's own message stands. Only shown where the data says so. */
export type Delivery = 'sending' | 'delivered' | 'read'

/** Hour and minute; the day is said once, between the bubbles of two days. */
export function clockOf(iso: string | null | undefined): string {
  if (!iso) return ''
  const time = new Date(iso)
  if (Number.isNaN(time.getTime())) return ''
  return `${String(time.getHours()).padStart(2, '0')}:${String(time.getMinutes()).padStart(2, '0')}`
}

/** Time and ticks, as they sit in a bubble's corner. */
export function BubbleStamp({ at, delivery, className, variant }: { at?: string | null | undefined; delivery?: Delivery | undefined; className?: string; variant?: 'overlay' }) {
  const clock = clockOf(at)
  if (!clock && !delivery) return null
  return (
    <span data-bubble-meta data-delivery={delivery} className={cn('bubble-meta', variant === 'overlay' && 'pointer-events-none !right-1.5 !bottom-1.5 rounded bg-black/60 px-1.5 py-0.5 !text-white [&_svg]:!text-white', className)}>
      {clock && <time dateTime={at ?? undefined}>{clock}</time>}
      {delivery === 'sending' && <Clock className="size-3" aria-label="发送中" />}
      {delivery === 'delivered' && <Check className="size-3.5" aria-label="已送达" />}
      {delivery === 'read' && <CheckCheck className="size-3.5 text-info" aria-label="已读" />}
    </span>
  )
}

const DESCEND: Record<string, true> = { DIV: true, UL: true, OL: true, LI: true, BLOCKQUOTE: true, SECTION: true, ARTICLE: true, P: true, H1: true, H2: true, H3: true, H4: true, H5: true, H6: true }
const SOLID: Record<string, true> = { PRE: true, TABLE: true, IMG: true, VIDEO: true, FIGURE: true, HR: true, IFRAME: true, SVG: true }

function boxed(node: Element): boolean {
  if (SOLID[node.tagName.toUpperCase()]) return true
  const flow = getComputedStyle(node).overflowX
  return flow !== '' && flow !== 'visible'
}

/**
 * Reserve the corner for the time. The last line of text gets an invisible
 * tail as wide as the stamp: a short line keeps the stamp beside it, a full
 * line pushes the tail, and the stamp with it, onto a line of its own. A
 * bubble that ends in a code block or a table has no last line to share, so
 * the stamp gets a strip under it.
 */
function reserve(root: HTMLElement): void {
  root.classList.remove('bubble-tail')
  root.querySelectorAll('.bubble-tail').forEach((node) => node.classList.remove('bubble-tail'))
  let node: Element = root
  let last = node.lastElementChild
  while (last && DESCEND[last.tagName] && !boxed(last)) {
    node = last
    last = node.lastElementChild
  }
  const below = last !== null && boxed(last)
  // A row of its own under the text (the fold toggle) already leaves the corner free.
  const row = last !== null && last.tagName === 'BUTTON' && !getComputedStyle(last).display.startsWith('inline')
  root.parentElement?.toggleAttribute('data-stamp-below', below)
  if (!below && !row) node.classList.add('bubble-tail')
}

export interface BubbleProps extends HTMLAttributes<HTMLDivElement> {
  at?: string | null | undefined
  delivery?: Delivery | undefined
  /** What “复制” puts on the clipboard. Without it the bubble has no menu of its own. */
  copy?: string | undefined
  children: ReactNode
}

/**
 * The two bubble shapes of every conversation, in the chat type size: what
 * others (and the Lulus) say tucks its corner in at the bottom left, what I
 * say at the bottom right. Width and wrapping stay with each page.
 */
export const BUBBLE_THEIRS = 'rounded-xl rounded-bl-[6px] bg-bubble px-3 py-2 text-chat'
export const BUBBLE_MINE = 'rounded-xl rounded-br-[6px] bg-bubble-own px-3 py-2 text-chat'

/** A message bubble: the time and ticks in its corner, and the menu on right click or long press. */
export function Bubble({ at, delivery, copy, className, children, ...props }: BubbleProps) {
  const body = useRef<HTMLDivElement>(null)
  const stamped = clockOf(at) !== '' || delivery !== undefined

  useLayoutEffect(() => {
    const root = body.current
    if (!root || !stamped) return
    reserve(root)
    // Markdown arrives after the plain text, and a fold changes what is last.
    const watch = new MutationObserver(() => reserve(root))
    watch.observe(root, { childList: true, subtree: true })
    return () => watch.disconnect()
  }, [stamped])

  const actionsFor = useCallback(
    (target: Element): BubbleAction[] => {
      const say = (text: string, done: string): void => {
        void copyText(text).then(
          () => toast.success(done),
          () => toast.error('复制不了，手动选一下'),
        )
      }
      const actions: BubbleAction[] = []
      if (copy) actions.push({ key: 'copy', label: '复制', icon: <Copy />, run: () => say(copy, '已复制') })
      const link = target.closest('a[href]')
      if (link instanceof HTMLAnchorElement) actions.push({ key: 'link', label: '复制链接', icon: <Copy />, run: () => say(link.href, '链接已复制') })
      return actions
    },
    [copy],
  )
  const menu = useBubbleMenu(actionsFor)

  return (
    <>
    <div {...props} {...(copy ? menu.bind : {})} data-bubble className={cn('bubble', stamped && 'bubble-stamped', delivery && 'bubble-ticked', className)}>
      <div ref={body} className="contents">
        {children}
      </div>
      <BubbleStamp at={at} delivery={delivery} />
    </div>
    {menu.node}
    </>
  )
}

/** Day of a message, said once above the first bubble of that day. */
export function dayOf(iso: string | null | undefined): string {
  if (!iso) return ''
  const time = new Date(iso)
  if (Number.isNaN(time.getTime())) return ''
  return `${time.getFullYear()}-${time.getMonth() + 1}-${time.getDate()}`
}

export function DayDivider({ at }: { at: string }) {
  const time = new Date(at)
  const today = new Date()
  const days = Math.round((new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() - new Date(time.getFullYear(), time.getMonth(), time.getDate()).getTime()) / 86_400_000)
  const label = days === 0 ? '今天' : days === 1 ? '昨天' : time.getFullYear() === today.getFullYear() ? `${time.getMonth() + 1}月${time.getDate()}日` : `${time.getFullYear()}年${time.getMonth() + 1}月${time.getDate()}日`
  return (
    <p data-day className="my-1 text-center text-[11px] text-muted-foreground">
      <time dateTime={at}>{label}</time>
    </p>
  )
}
