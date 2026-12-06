import { ImageOff, Pause, Play } from '@/components/icons'
import { useEffect, useRef, useState } from 'react'

import { cn } from '@/lib/utils'

import type { MediaClip } from './types'

/** What the device can afford: save-data and slow networks start on the poster. */
function frugal(): boolean {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection
  return connection?.saveData === true || ['2g', '3g', 'slow-2g'].includes(connection?.effectiveType ?? '')
}

/**
 * List cover: poster or first frame, video only on hover/focus on desktop and
 * on an explicit tap on phones. Never more than the hovered card decodes.
 */
export function Cover({
  clip,
  portrait,
  alt,
  className,
  dimmed,
  active,
  onClick,
  noToggle,
  children,
}: {
  clip?: MediaClip
  portrait?: string | null
  alt: string
  className?: string
  dimmed?: boolean
  active?: boolean
  onClick?: () => void
  /** Small thumbnails inside another button: no tap-to-play control. */
  noToggle?: boolean
  children?: React.ReactNode
}) {
  const video = useRef<HTMLVideoElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const [playing, setPlaying] = useState(false)
  const [failed, setFailed] = useState(false)
  const [wanted, setWanted] = useState(false)

  useEffect(() => {
    const node = box.current
    if (!node || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) {
        video.current?.pause()
        setWanted(false)
        setPlaying(false)
      }
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  // The poster stays until something asks for the clip; leaving stops it again.
  useEffect(() => {
    if (!wanted) return
    setFailed(false)
    void video.current?.play().then(() => setPlaying(true)).catch(() => setPlaying(false))
  }, [wanted, clip?.url])

  const start = (force = false): void => {
    if (!clip) return
    if (!force && frugal()) return
    setWanted(true)
  }
  const stop = (): void => {
    video.current?.pause()
    if (video.current) video.current.currentTime = 0
    setWanted(false)
    setPlaying(false)
  }

  useEffect(() => {
    if (!active) return
    start()
  }, [active, clip?.url])

  return (
    <div
      ref={box}
      className={cn('pet-frame relative aspect-square overflow-hidden rounded-lg bg-muted', dimmed && 'opacity-70 grayscale', className)}
      onMouseEnter={() => start()}
      onMouseLeave={() => { if (active) start(); else stop() }}
      onFocus={() => start()}
      onClick={onClick}
      onBlur={stop}
    >
      {clip?.kind === 'image' ? (
        <img className="size-full object-cover" src={clip.thumb ?? clip.url} alt={alt} loading="lazy" onError={() => setFailed(true)} />
      ) : clip && wanted && !failed ? (
        <video
          ref={video}
          className="size-full object-cover"
          poster={clip.poster}
          preload="metadata"
          muted
          loop
          playsInline
          src={clip.url}
          aria-label={alt}
          onError={() => setFailed(true)}
        />
      ) : clip?.poster ? (
        <img className="size-full object-cover" src={clip.poster} alt={alt} loading="lazy" onError={() => setFailed(true)} />
      ) : portrait ? (
        <img className="size-full object-cover" src={portrait} alt={alt} loading="lazy" onError={() => setFailed(true)} />
      ) : null}
      {failed && (
        <div className="absolute inset-0 grid place-items-center bg-muted text-muted-foreground">
          <ImageOff className="size-5" />
        </div>
      )}
      {!failed && !portrait && !clip && (
        <div className="absolute inset-0 grid place-items-center text-muted-foreground">
          <ImageOff className="size-5" />
        </div>
      )}
      {clip && clip.kind !== 'image' && !noToggle && (
        <button
          type="button"
          className="absolute right-1.5 bottom-1.5 z-[2] grid size-7 place-items-center rounded-full bg-background/60 text-foreground backdrop-blur-sm after:absolute after:-inset-1.5 md:hidden"
          aria-label={playing ? '暂停' : '播放'}
          onClick={(event) => {
            event.preventDefault()
            if (playing) stop()
            else start(true)
          }}
        >
          {playing ? <Pause className="size-3" /> : <Play className="size-3" />}
        </button>
      )}
      {children}
    </div>
  )
}

/**
 * Detail stage: silent, loops the loop clips, and plays signature or potion
 * clips once. Tapping the stage retriggers it; frugal devices start on the
 * poster.
 */
export function Stage({
  clip,
  portrait,
  alt,
  className,
  onTap,
  token = 0,
}: {
  clip?: MediaClip
  portrait?: string | null
  alt: string
  className?: string
  onTap?: () => void
  /** Bumped by the caller to restart the same clip. */
  token?: number
}) {
  const video = useRef<HTMLVideoElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const [paused, setPaused] = useState(() => frugal())
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const once = clip !== undefined && !/^(idle|working)/.test(clip.name)
  const showVideo = visible && !paused && !failed && !!clip && clip.kind !== 'image'

  useEffect(() => {
    if (token > 0) setPaused(false)
  }, [token])

  useEffect(() => {
    const node = box.current
    if (!node || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver((entries) => {
      const seen = entries.some((entry) => entry.isIntersecting)
      setVisible(seen)
      if (!seen) video.current?.pause()
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    setFailed(false)
    if (!showVideo) return
    const node = video.current
    if (!node) return
    node.muted = true
    node.currentTime = 0
    void node.play().catch(() => setPaused(true))
  }, [clip?.url, showVideo, attempt, token])

  return (
    <div
      ref={box}
      className={cn('pet-frame relative aspect-square overflow-hidden rounded-xl bg-muted', onTap && 'cursor-pointer', className)}
      onClick={() => {
        if (paused) {
          setPaused(false)
          return
        }
        setAttempt((value) => value + 1)
        onTap?.()
      }}
    >
      {clip?.kind === 'image' ? (
        <img className="size-full object-cover" src={clip.thumb ?? clip.url} alt={alt} onError={() => setFailed(true)} />
      ) : showVideo ? (
        <video
          key={`${clip.url}-${attempt}-${token}`}
          ref={video}
          className="size-full object-cover"
          poster={clip.poster}
          preload="metadata"
          muted
          loop={!once}
          playsInline
          src={clip.url}
          aria-label={alt}
          onError={() => setFailed(true)}
          onEnded={() => setPaused(true)}
        />
      ) : clip?.poster ? (
        <img className="size-full object-cover" src={clip.poster} alt={alt} onError={() => setFailed(true)} />
      ) : portrait ? (
        <img className="size-full object-cover" src={portrait} alt={alt} onError={() => setFailed(true)} />
      ) : (
        <div className="absolute inset-0 grid place-items-center text-muted-foreground">
          <ImageOff className="size-6" />
        </div>
      )}
      {failed && (
        <div className="absolute inset-0 grid place-items-center gap-2 bg-muted/90 text-xs text-muted-foreground">
          <span>{clip?.kind === 'image' ? '画面加载失败' : '短片加载失败'}</span>
          <button
            type="button"
            className="underline"
            onClick={(event) => {
              event.stopPropagation()
              setAttempt((value) => value + 1)
              setPaused(false)
            }}
          >
            重试
          </button>
        </div>
      )}
      {clip && clip.kind !== 'image' && !failed && (
        <button
          type="button"
          className="absolute right-2 bottom-2 z-[2] grid size-8 place-items-center rounded-full bg-background/70 text-foreground backdrop-blur-sm"
          aria-label={paused ? '播放' : '暂停'}
          onClick={(event) => {
            event.stopPropagation()
            setPaused((value) => !value)
          }}
        >
          {paused ? <Play className="size-4" /> : <Pause className="size-4" />}
        </button>
      )}
      {paused && !failed && clip && clip.kind !== 'image' && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <span className="grid size-12 place-items-center rounded-full bg-background/70 text-foreground">
            <Play className="size-6" />
          </span>
        </div>
      )}
    </div>
  )
}
