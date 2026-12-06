import { useEffect, useRef, useState } from 'react'

import { useMediaQuery } from '@/hooks/use-media'
import { cn } from '@/lib/utils'

import type { AgentClip } from './model'

/** No portrait? The first character still says who this is. */
function Initial({ name, className }: { name: string; className?: string }) {
  const first = [...name.trim()][0] ?? '噜'
  return (
    <span className={cn('font-medium text-muted-foreground', className)} aria-label={name} role="img">
      {first.toUpperCase()}
    </span>
  )
}

/**
 * Still picture for lists; the header owns the moving one. `busy` lights the
 * orange ring: the one place the accent says "working".
 */
export function AgentAvatar({ src, name, className, busy }: { src: string | null | undefined; name: string; className?: string; busy?: boolean }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [src])
  return (
    <span className={cn('relative grid size-10 shrink-0 place-items-center rounded-full', className)} data-busy={busy ? '1' : undefined}>
      <span className="pet-frame grid size-full place-items-center overflow-hidden rounded-full bg-muted">
        {src && !failed ? (
          <img src={src} alt="" className="size-full object-cover" loading="lazy" onError={() => setFailed(true)} />
        ) : (
          <Initial name={name} className="text-sm" />
        )}
      </span>
      {busy && <span aria-hidden className="pointer-events-none absolute -inset-[3px] animate-breathe rounded-full border-2 border-seal" />}
    </span>
  )
}

/**
 * The pet itself. Chat headers keep the still frame; `motion` opts into the
 * clip (pet pages and the greeting tap). Reduced motion keeps the still.
 */
export function AgentStage({
  clip,
  mode = 'loop',
  portrait,
  name,
  className,
  compact,
  onClipEnd,
  onTap,
  token = 0,
  motion = false,
}: {
  clip: AgentClip | null
  mode?: 'loop' | 'once'
  portrait: string | null | undefined
  name: string
  className?: string
  compact?: boolean
  onClipEnd?: () => void
  onTap?: () => void
  /** Bumped by the caller to restart the same clip. */
  token?: number
  /** Play the clip; otherwise show its poster or the portrait. */
  motion?: boolean
}) {
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)')
  const video = useRef<HTMLVideoElement>(null)
  const [failed, setFailed] = useState(false)
  const [tapped, setTapped] = useState(false)
  // A broken video must fall back like a broken picture does.
  const moving = (motion || tapped) && !!clip && clip.kind !== 'image' && !reduced && !failed

  useEffect(() => {
    setFailed(false)
    if (!moving) return
    const node = video.current
    if (!node) return
    node.currentTime = 0
    void node.play().catch(() => setFailed(true))
  }, [clip?.url, moving])

  const frame = (
    <div className={cn('pet-frame relative overflow-hidden bg-muted', className)}>
      {moving && clip ? (
        <video
          key={`${clip.url}-${token}`}
          ref={video}
          className="size-full object-cover"
          poster={clip.poster ?? portrait ?? undefined}
          src={clip.url}
          muted
          playsInline
          loop={mode === 'loop'}
          preload="metadata"
          aria-label={name}
          onError={() => setFailed(true)}
          onEnded={mode === 'once' ? onClipEnd : undefined}
        />
      ) : clip?.kind === 'image' ? (
        <img src={clip.poster ?? clip.url} alt={name} className="size-full object-cover" onError={() => setFailed(true)} />
      ) : (clip?.poster ?? portrait) && !failed ? (
        <img src={clip?.poster ?? portrait ?? undefined} alt={name} className="size-full object-cover" onError={() => setFailed(true)} />
      ) : (
        <Initial name={name} className={compact ? 'text-[13px]' : 'text-2xl'} />
      )}
    </div>
  )
  if (!onTap) return frame
  return (
    <button
      type="button"
      onClick={() => {
        setTapped(true)
        onTap()
      }}
      aria-label={`跟${name}打招呼`}
      className={cn('block shrink-0', className)}
    >
      {frame}
    </button>
  )
}
