import { useId, useLayoutEffect, useRef, useState } from 'react'

import { cn } from '@/lib/utils'

import { blurFor, rememberImage, wasLoaded } from './blur'

export interface CatHeadProps {
  className?: string
  /** Accessible name. Without one the head is decorative. */
  label?: string
}

const EYES = [
  'M14.87 18.58H18.34a0.95 0.95 0 0 1 0.95 0.95V30.06a0.95 0.95 0 0 1 -0.95 0.95H12.18a0.95 0.95 0 0 1 -0.95 -0.95V22.22a0.95 0.95 0 0 1 0.95 -0.95H13.54a0.38 0.38 0 0 0 0.38 -0.38V19.54a0.95 0.95 0 0 1 0.95 -0.95Z',
  'M32.34 18.58H35.82a0.95 0.95 0 0 1 0.95 0.95V30.06a0.95 0.95 0 0 1 -0.95 0.95H29.66a0.95 0.95 0 0 1 -0.95 -0.95V22.22a0.95 0.95 0 0 1 0.95 -0.95H31.01a0.38 0.38 0 0 0 0.38 -0.38V19.54a0.95 0.95 0 0 1 0.95 -0.95Z',
]

/**
 * The stand-in for a picture that failed or does not exist: the frame filled
 * with grey fur seen up close and the mascots' two black felt eyes on it. No
 * outline, and the eyes stay black on dark surfaces, as on the mascots.
 */
export function CatHead({ className, label }: CatHeadProps) {
  // Ids are document-wide and many heads share a page.
  const id = useId().replace(/\W/g, '')
  return (
    <svg
      viewBox="0 0 48 48"
      preserveAspectRatio="xMidYMid slice"
      focusable="false"
      {...(label ? { role: 'img' as const, 'aria-label': label } : { 'aria-hidden': true as const })}
      data-cat-head
      className={cn('size-full', className)}
    >
      <defs>
        <radialGradient id={`${id}g`} cx="0.32" cy="0.24" r="0.95">
          <stop offset="0" stopColor="var(--cat-fur-light)" />
          <stop offset="1" stopColor="var(--cat-fur-shade)" />
        </radialGradient>
        <filter id={`${id}n`} x="0" y="0" width="100%" height="100%">
          <feTurbulence type="fractalNoise" baseFrequency="2.4" numOctaves="3" seed="7" />
          <feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 0.9 -0.3" />
          <feComposite in2="SourceGraphic" operator="in" />
        </filter>
        <filter id={`${id}s`} x="-30%" y="-30%" width="160%" height="170%">
          <feGaussianBlur stdDeviation="0.7" />
        </filter>
      </defs>
      <rect width="48" height="48" fill={`url(#${id}g)`} />
      <rect width="48" height="48" fill="#000" filter={`url(#${id}n)`} opacity="0.16" />
      <g transform="translate(0.3 0.7)" fill="#000" opacity="0.28" filter={`url(#${id}s)`}>
        {EYES.map((d) => <path key={d} d={d} />)}
      </g>
      <g fill="#1b1b1d">
        {EYES.map((d) => <path key={d} d={d} />)}
      </g>
    </svg>
  )
}

/**
 * A picture in a frame that never shows alt text, a broken icon or an empty
 * square. Seen before in this session: it is simply there. Seen on this device
 * before: its own colours hold the place and it fades in over them. Never
 * seen: a quiet surface. The drawn head is only for a picture that failed or
 * does not exist.
 */
export function LuluImage({
  src,
  fallback,
  alt,
  className,
  imgClassName,
  transparent,
  onError,
}: {
  src: string | null | undefined
  fallback?: string | null
  alt: string
  /** Size and shape of the frame. */
  className?: string
  imgClassName?: string
  /** No plate behind the picture while it loads. */
  transparent?: boolean
  onError?: () => void
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const fallbackUsed = !!src && failedSrc === src
  const shown = fallbackUsed ? fallback : src
  const known = !!shown && wasLoaded(shown)
  const [loaded, setLoaded] = useState(known)
  const [failed, setFailed] = useState(false)
  // A picture that was already there must not fade in again on every mount.
  const [instant, setInstant] = useState(known)
  // The smudge leaves once the picture covers it, or it would show through a
  // picture with transparent corners.
  const [settled, setSettled] = useState(known)
  const image = useRef<HTMLImageElement>(null)

  useLayoutEffect(() => {
    const now = !!shown && wasLoaded(shown)
    // The browser may hold it decoded already; then no frame without it.
    const ready = now || (!!image.current?.complete && image.current.naturalWidth > 0)
    setLoaded(ready)
    setInstant(ready)
    setSettled(ready)
    setFailed(false)
  }, [shown])

  const head = !shown || failed
  const blur = shown && !head ? blurFor(shown) : null

  return (
    <span className={cn('relative block overflow-hidden', !transparent && 'bg-muted', className)}>
      {head ? (
        <CatHead {...(shown ? {} : { label: alt })} />
      ) : settled ? null : blur ? (
        <img src={blur} alt="" aria-hidden data-image-blur className="absolute inset-0 size-full scale-125 object-cover blur-md dark:brightness-75" />
      ) : (
        !loaded && <span aria-hidden data-image-wait className="image-wait absolute inset-0" />
      )}
      {shown && (
        <img
          key={shown}
          ref={image}
          src={shown}
          alt={alt}
          loading="lazy"
          decoding="async"
          onLoad={(event) => {
            rememberImage(shown, event.currentTarget)
            setLoaded(true)
          }}
          onTransitionEnd={() => loaded && setSettled(true)}
          onError={() => {
            setLoaded(false)
            if (!fallbackUsed && fallback && fallback !== src) setFailedSrc(src ?? null)
            else {
              setFailed(true)
              onError?.()
            }
          }}
          className={cn('absolute inset-0 size-full object-cover', !instant && 'transition-opacity duration-500 ease-out', loaded && !head ? 'opacity-100' : 'opacity-0', imgClassName)}
        />
      )}
    </span>
  )
}
