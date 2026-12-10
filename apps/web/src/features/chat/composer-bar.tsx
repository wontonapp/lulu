import { createContext, useContext, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

import { PaperclipTinted, Send, Stop } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { CAPSULE } from '@/features/shell/dock'
import { cn } from '@/lib/utils'

import { composerActions, type ComposerState } from './composer-actions'

/**
 * Type metrics shared by every chat input and the ghost text laid over it.
 * One line in the chat size plus the padding is exactly a control's height,
 * so a single line sits level with the buttons without any per-page offset.
 */
export const COMPOSER_TEXT = 'px-1 py-(--control-pad) text-chat break-words'

export const COMPOSER_INPUT = cn(
  COMPOSER_TEXT,
  'block max-h-48 min-h-(--control) w-full resize-none bg-transparent outline-none placeholder:text-muted-foreground',
)

/**
 * The input capsule of every conversation: rows on top, then one line of
 * controls around the input. Controls hang from the bottom of that line, so
 * they are level with a single line of text and stay under the last line as
 * the text grows; rows only ever push the capsule upwards.
 */
const AboveSlot = createContext<HTMLElement | null>(null)

/**
 * Floats its children over the capsule, as wide as the capsule, from wherever
 * in the composer they are rendered: a pick list opened by the input must not
 * be squeezed between the buttons or cover the rows inside the capsule.
 */
export function ComposerAbove({ children }: { children: ReactNode }) {
  const slot = useContext(AboveSlot)
  return slot ? createPortal(children, slot) : <div className="absolute inset-x-0 bottom-full z-10">{children}</div>
}

export function ComposerBar({ rows, start, end, children, className, style }: {
  rows?: ReactNode
  start?: ReactNode
  end?: ReactNode
  children: ReactNode
  className?: string
  style?: CSSProperties
}) {
  const [above, setAbove] = useState<HTMLElement | null>(null)
  return (
    <AboveSlot.Provider value={above}>
      <div className={cn(CAPSULE, 'relative p-[5px]', className)} {...(style ? { style } : {})}>
        <div ref={setAbove} className="absolute inset-x-0 bottom-full z-10" />
        <div className="flex flex-col gap-2 px-2.5 pt-1.5 pb-1 text-xs empty:hidden">{rows}</div>
        <div className="flex items-end gap-1">
          {start}
          <div className="relative min-w-0 flex-1">{children}</div>
          {end}
        </div>
      </div>
    </AboveSlot.Provider>
  )
}

/**
 * A control of the composer: a thumb-sized target around a 24 px icon and no
 * fill of its own, so attach, microphone, send and stop weigh the same on the line.
 */
export function ComposerButton({ className, ...props }: ComponentProps<typeof Button>) {
  return <Button variant="ghost" size="icon-lg" className={cn("size-(--control) rounded-full [&_svg:not([class*='size-'])]:size-6", className)} {...props} />
}

export function AttachButton(props: ComponentProps<typeof Button>) {
  return (
    <ComposerButton aria-label="添加附件" {...props}>
      <PaperclipTinted />
    </ComposerButton>
  )
}

export function SendButton({ className, ...props }: ComponentProps<typeof Button>) {
  return (
    <ComposerButton aria-label="发送" className={cn('disabled:opacity-35', className)} {...props}>
      <Send />
    </ComposerButton>
  )
}

export function StopButton({ stopping, ...props }: ComponentProps<typeof Button> & { stopping?: boolean }) {
  return (
    <ComposerButton aria-label="停止" disabled={stopping} {...props}>
      {stopping ? <Spinner className="size-6" /> : <Stop />}
    </ComposerButton>
  )
}

/**
 * The one button at the end of the line, stop or send as `composerActions`
 * decides; both are the same size, so the controls beside it never move. Stop
 * locks itself until the page's stop call settles, so a second tap cannot
 * stop twice; a page without `onStop` has no way to stop and shows none.
 */
export function ComposerActions({ state, track, onSend, onStop }: {
  state: Omit<ComposerState, 'canStop'>
  track: 'chat.send' | 'dm.send' | 'group.send'
  /** Without it the send button submits the surrounding form. */
  onSend?: () => void
  onStop?: () => Promise<void> | void
}) {
  const [stopping, setStopping] = useState(false)
  const stopped = useRef(false)
  const view = composerActions({ ...state, canStop: !!onStop })
  const stop = async (): Promise<void> => {
    if (!onStop || stopped.current) return
    stopped.current = true
    setStopping(true)
    try {
      await onStop()
    } finally {
      stopped.current = false
      setStopping(false)
    }
  }
  return view.action === 'stop'
    ? <StopButton type="button" stopping={stopping} onClick={() => void stop()} />
    : <SendButton data-track={track} disabled={view.disabled} {...(onSend ? { type: 'button' as const, onClick: onSend } : { type: 'submit' as const })} />
}

/** A text tool on the row above the input (pick a project, call my Lulu, draft a line). */
export function ComposerTool({ className, ...props }: ComponentProps<typeof Button>) {
  return <Button variant="ghost" size="sm" className={cn('tap relative -mx-1.5 h-7 rounded-full px-2 text-xs text-muted-foreground', className)} {...props} />
}

/** The suggestion's tail, drawn in place after what is typed. */
export function GhostText({ typed, ghost }: { typed: string; ghost: string }) {
  return (
    <div aria-hidden className={cn(COMPOSER_TEXT, 'pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap')}>
      <span className="invisible">{typed}</span>
      <span className="text-muted-foreground/60">{ghost}</span>
    </div>
  )
}
