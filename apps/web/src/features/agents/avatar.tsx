import { useEffect, useRef, useState } from 'react'

import { LuluImage } from '@/components/cat-head'
import { ClipLayer, StillImage } from '@/components/cat-head/clip'
import { useMediaQuery } from '@/hooks/use-media'
import { alphaUrl } from '@/features/pets/alpha'
import { cn } from '@/lib/utils'

import type { AgentClip } from './model'

/** Still picture for lists; the header owns the moving one. */
export function AgentAvatar({
  src,
  fallback,
  name,
  className,
  busy,
  transparent,
}: {
  src: string | null | undefined
  fallback?: string | null
  name: string
  className?: string
  busy?: boolean
  transparent?: boolean
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const fallbackUsed = !!src && failedSrc === src
  const shown = fallbackUsed ? fallback : src
  const seeThrough = !!transparent && !fallbackUsed
  return (
    <span className={cn('relative grid size-10 shrink-0 place-items-center rounded-full', className)} data-busy={busy ? '1' : undefined}>
      <span
        className={cn('pet-frame grid size-full place-items-center overflow-hidden rounded-full', seeThrough && 'pet-frame-alpha')}
        title={name}
      >
        {seeThrough && <span aria-hidden className="pet-ground" />}
        <LuluImage
          src={shown}
          alt={src ? '' : name}
          className="size-full"
          {...(seeThrough ? { transparent: true } : {})}
          onError={() => {
            if (!fallbackUsed && fallback && fallback !== src) setFailedSrc(src ?? null)
          }}
        />
      </span>
    </span>
  )
}

/** A pass still on screen this long after its replacement arrived has stalled. */
const STALLED_MS = 12_000

/**
 * The pet itself. Chat headers keep the still frame; `motion` opts into the
 * clip (pet pages and the greeting tap). Reduced motion keeps the still.
 *
 * A clip that has a frame on screen runs to its end before another clip, or
 * the still, replaces it: statuses can change faster than a clip is long.
 */
export function AgentStage({
  clip: nextClip,
  mode: nextMode = 'loop',
  portrait,
  fallback,
  transparent,
  name,
  className,
  compact,
  onClipEnd,
  onTap,
  token: nextToken = 0,
  motion = false,
  now = false,
}: {
  clip: AgentClip | null
  mode?: 'loop' | 'once'
  portrait: string | null | undefined
  fallback?: string | null
  transparent?: boolean
  name: string
  className?: string
  compact?: boolean
  onClipEnd?: () => void
  onTap?: () => void
  /** Bumped by the caller to restart the same clip. */
  token?: number
  /** Play the clip; otherwise show its poster or the portrait. */
  motion?: boolean
  /** The reader asked for this clip: do not wait for the one on screen. */
  now?: boolean
}) {
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)')
  const video = useRef<HTMLVideoElement>(null)
  const [failed, setFailed] = useState(false)
  const [alphaBroken, setAlphaBroken] = useState(false)
  const [stillFallback, setStillFallback] = useState(false)
  const [clipReady, setClipReady] = useState(false)
  const [tapped, setTapped] = useState(false)
  const [passOn, setPassOn] = useState(false)
  const [shown, setShown] = useState({ clip: nextClip, mode: nextMode, token: nextToken })
  const changed = shown.clip?.url !== nextClip?.url || shown.token !== nextToken
  const held = changed && passOn && !now
  const { clip, mode, token } = held ? shown : { clip: nextClip, mode: nextMode, token: nextToken }
  useEffect(() => {
    if (changed && !held) setShown({ clip: nextClip, mode: nextMode, token: nextToken })
  }, [changed, held, nextClip, nextMode, nextToken])
  useEffect(() => {
    if (!held) return
    const timer = setTimeout(() => setPassOn(false), STALLED_MS)
    return () => clearTimeout(timer)
  }, [held])
  // A broken video must fall back like a broken picture does.
  const moving = (motion || tapped || passOn) && !!clip && clip.kind !== 'image' && !reduced && !failed
  const alphaSrc = clip ? alphaUrl(clip) : null
  const alpha = !!alphaSrc && !alphaBroken
  const src = clip ? (alpha ? alphaSrc! : clip.url) : ''
  const stills = alpha ? [portrait, clip?.poster, fallback] : [clip?.poster, portrait, fallback]
  const showingAlpha = moving && clip && alpha && clipReady
  const transparentFrame = moving && clip ? (showingAlpha || (alpha && !stillFallback)) : (clip ? alpha && !stillFallback : !!transparent && !stillFallback)

  useEffect(() => {
    setFailed(false)
    setAlphaBroken(false)
    setStillFallback(false)
  }, [clip?.url, portrait, fallback])

  useEffect(() => {
    if (!moving) return
    const node = video.current
    if (!node) return
    node.currentTime = 0
    void node.play().catch(() => setFailed(true))
  }, [src, moving, token])

  const frame = (
    <div className={cn('pet-frame relative overflow-hidden', transparentFrame && 'pet-frame-alpha', className)}>
      {clip?.kind === 'image' ? (
        <LuluImage src={clip.poster ?? clip.url} alt={name} className="size-full" {...(transparentFrame ? { transparent: true } : {})} />
      ) : (
        <StillImage sources={stills} alt={name} className="size-full" transparent={transparentFrame} covered={showingAlpha} onStep={(step) => setStillFallback(step > 0)} />
      )}
      {moving && clip && (
        <ClipLayer
          key={`${src}-${token}`}
          ref={video}
          src={src}
          label={name}
          loop={!clip && mode === 'loop'}
          onReadyChange={(ready) => { setClipReady(ready); setPassOn(ready) }}
          onError={() => { setClipReady(false); setPassOn(false); if (alpha) setAlphaBroken(true); else setFailed(true) }}
          onEnded={() => {
            setPassOn(false)
            // The end of a clip that was only being let out is not the new clip's end.
            if (!held) onClipEnd?.()
          }}
        />
      )}
      {transparentFrame && <span aria-hidden className="pet-ground" />}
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
