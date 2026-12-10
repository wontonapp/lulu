import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Ref } from 'react'

import { cn } from '@/lib/utils'

import { LuluImage } from './index'

/**
 * A picture with stand-ins: the next address is tried when one fails, and the
 * drawn head is left for when none of them loads or there is none.
 */
export function StillImage({
  sources,
  alt,
  className,
  transparent,
  covered,
  reset,
  onStep,
}: {
  sources: (string | null | undefined)[]
  alt: string
  className?: string
  transparent?: boolean
  /** The clip above has its own frame and hides this one. */
  covered?: boolean
  /** A replay puts the first stand-in back. */
  reset?: unknown
  onStep?: (step: number) => void
}) {
  const list = sources.filter((src): src is string => !!src)
  const key = list.join('\n')
  const [skip, setSkip] = useState(0)
  useEffect(() => setSkip(0), [key, reset])
  return (
    <span
      data-still
      aria-hidden={covered || undefined}
      style={{ opacity: covered ? 0 : 1 }}
      className={cn('block', covered && 'transition-opacity duration-200 motion-reduce:transition-none', className)}
    >
      <LuluImage className="size-full" src={list[Math.min(skip, list.length - 1)]} alt={alt} {...(transparent ? { transparent: true } : {})} onError={() => {
        const next = Math.min(skip + 1, list.length)
        setSkip(next)
        onStep?.(next)
      }} />
    </span>
  )
}

/**
 * A clip laid over its still picture. It stays invisible until a frame of it
 * is decoded, so asking for the clip never empties the frame: the still is
 * what shows while it loads, and what is left if it fails.
 */
export function ClipLayer({
  src,
  label,
  loop,
  autoPlay,
  ref,
  onReadyChange,
  onError,
  onEnded,
}: {
  src: string
  label: string
  loop?: boolean
  autoPlay?: boolean
  ref?: Ref<HTMLVideoElement>
  /** Whether this layer currently shows its own frame. */
  onReadyChange?: (ready: boolean) => void
  onError?: () => void
  onEnded?: (() => void) | undefined
}) {
  // Kept as the address that has a frame, not as a flag: another address is
  // hidden in the same render, and no effect can undo a frame that came early.
  const [shownSrc, setShownSrc] = useState<string | null>(null)
  const node = useRef<HTMLVideoElement | null>(null)
  const readyRef = useRef(onReadyChange)
  readyRef.current = onReadyChange
  const reveal = (): void => setShownSrc(src)
  const attach = useCallback((element: HTMLVideoElement | null) => {
    node.current = element
    if (typeof ref === 'function') ref(element)
    else if (ref) ref.current = element
  }, [ref])
  // A cached clip can have its frame before any listener is attached; and an
  // address that comes back has to earn its frame again, the element having
  // dropped it in between.
  useLayoutEffect(() => {
    setShownSrc((node.current?.readyState ?? 0) >= HTMLMediaElement.HAVE_CURRENT_DATA ? src : null)
  }, [src])
  useLayoutEffect(() => {
    readyRef.current?.(shownSrc === src)
  }, [shownSrc, src])
  useLayoutEffect(() => () => readyRef.current?.(false), [])
  return (
    <video
      ref={attach}
      className="absolute inset-0 size-full object-cover transition-opacity duration-200 motion-reduce:transition-none"
      style={{ opacity: shownSrc === src ? 1 : 0 }}
      preload="metadata"
      muted
      loop={loop}
      autoPlay={autoPlay}
      playsInline
      src={src}
      aria-label={label}
      // WebKit can go straight to playing without loadeddata; any sign of a frame counts.
      onLoadedData={reveal}
      onCanPlay={reveal}
      onPlaying={reveal}
      onTimeUpdate={reveal}
      onError={onError}
      onEnded={onEnded}
    />
  )
}
