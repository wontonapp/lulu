import { useEffect, useRef, useState } from 'react'

import { CloudCheck, CloudOff, ServerAlert, SignalAlert, WifiOff, type IconComponent } from '@/components/icons-core'
import { probeNow, useLinkTrouble, type NetStatus, type StreamHealth } from '@/lib/network'
import { cn } from '@/lib/utils'

function trouble(status: NetStatus, stream: StreamHealth): { Icon: IconComponent; say: string } {
  if (status === 'offline') return { Icon: WifiOff, say: '没有网络，联网后会自动接上' }
  if (status === 'server_error') return { Icon: ServerAlert, say: '服务器出了点问题，正在重试' }
  if (status === 'reconnecting' || stream === 'reconnecting') return { Icon: CloudOff, say: '连不上服务器，正在重连' }
  return { Icon: SignalAlert, say: '网很慢，还在等' }
}

const PLACE = {
  // In a top bar's row, after the page's own controls.
  bar: 'relative',
  // The main conversation's free top-right corner, a mirror of its back corner.
  corner: 'chat-corner right-3',
  // A page with no top bar: the screen's top-right corner. Hidden while a bar shows its own.
  float: 'fixed top-[calc(env(safe-area-inset-top)+4px)] right-1.5 z-50 md:top-2 md:right-3',
} as const

/**
 * The one sign of a bad link: an icon in the top bar that lights only after
 * the link has been bad for a while, a sentence under it when it stays bad,
 * and a tap tries again. It takes no row, so nothing below it moves. Widgets
 * report their own data problems in place and never paint a link sign.
 */
export function LinkStatus({ place = 'bar', className }: { place?: keyof typeof PLACE; className?: string }) {
  const { status, stream, bad, show, long } = useLinkTrouble()
  const [back, setBack] = useState<{ said: boolean } | null>(null)
  const seen = useRef({ shown: false, said: false })
  useEffect(() => {
    if (bad) {
      // Only a sign the reader actually saw may say "back".
      seen.current = { shown: seen.current.shown || show, said: seen.current.said || long }
      setBack(null)
      return
    }
    if (!seen.current.shown) return
    const said = seen.current.said
    seen.current = { shown: false, said: false }
    setBack({ said })
    const timer = window.setTimeout(() => setBack(null), 2_000)
    return () => window.clearTimeout(timer)
  }, [bad, show, long])
  // A bar or corner leaves a mark even while dark, so the screen-corner sign
  // stays away from a page that has its own place for it.
  if (bad ? !show : !back) return place === 'float' ? null : <span hidden data-link-host />
  const { Icon, say } = back ? { Icon: CloudCheck, say: '已经连上了' } : trouble(status, stream)
  const sentence = back ? back.said : long
  return (
    <span role="status" data-link-status={place} data-link-host={place === 'float' ? undefined : ''} className={cn('shrink-0', PLACE[place], className)}>
      <button
        type="button"
        data-kubai-trigger
        disabled={back !== null}
        onClick={probeNow}
        aria-label={back ? say : `${say}，点一下重试`}
        className={cn('grid size-11 place-items-center rounded-full', place === 'bar' ? 'hover:bg-muted md:size-9' : 'glass')}
      >
        <Icon className="size-5 md:size-[18px]" />
      </button>
      {sentence && (
        <span className={cn('pointer-events-none absolute top-full right-0 z-30 mt-1 w-max rounded-2xl border bg-popover px-3 py-2 text-[13px] leading-5 text-popover-foreground shadow-md', place === 'corner' ? 'max-w-[9rem]' : 'max-w-[min(15rem,calc(100vw-1.5rem))]')}>
          {say}
        </span>
      )}
    </span>
  )
}
