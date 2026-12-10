import { Pause, Play } from '@/components/icons'
import { LuluImage } from '@/components/cat-head'
import { ClipLayer, StillImage } from '@/components/cat-head/clip'
import { useEffect, useRef, useState } from 'react'

import { cn } from '@/lib/utils'

import { alphaUrl } from './alpha'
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
  portraitFallback,
  alt,
  transparent,
  className,
  dimmed,
  active,
  onClick,
  noToggle,
  children,
}: {
  clip?: MediaClip
  portrait?: string | null
  portraitFallback?: string | null
  alt: string
  className?: string
  dimmed?: boolean
  active?: boolean
  onClick?: () => void
  /** Transparent art: no plate behind it, and a faint ground shadow. */
  transparent?: boolean
  /** Small thumbnails inside another button: no tap-to-play control. */
  noToggle?: boolean
  children?: React.ReactNode
}) {
  const video = useRef<HTMLVideoElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const [playing, setPlaying] = useState(false)
  const [failed, setFailed] = useState(false)
  const [alphaBroken, setAlphaBroken] = useState(false)
  const [wanted, setWanted] = useState(false)
  const [stillStep, setStillStep] = useState(0)
  const [clipReady, setClipReady] = useState(false)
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

  const alphaSrc = clip ? alphaUrl(clip) : null
  const alpha = !!alphaSrc && !alphaBroken
  const src = clip ? (alpha ? alphaSrc! : clip.url) : ''
  const stills = [
    ...new Set(
      (alpha ? [portrait, clip?.portrait, portraitFallback, clip?.poster] : [clip?.poster, clip?.portrait, portrait, portraitFallback]).filter(
        (one): one is string => !!one,
      ),
    ),
  ]
  const moving = clip && clip.kind !== 'image' && wanted && !failed ? src : undefined
  const showingAlpha = !!moving && alpha && clipReady
  const transparentFrame = clip ? (showingAlpha || (alpha && !failed && stillStep === 0)) : !!transparent && stillStep === 0

  useEffect(() => {
    setFailed(false)
    setAlphaBroken(false)
    setStillStep(0)
  }, [clip?.url, portrait, portraitFallback])

  // The poster stays until something asks for the clip; leaving stops it again.
  useEffect(() => {
    const node = video.current
    if (!moving || !node) return
    // An answer that arrives after leaving or after the next clip took over says nothing about what is on screen.
    let stale = false
    void node.play().then(() => { if (!stale) setPlaying(true) }).catch((error: unknown) => {
      if (stale) return
      // Refused by the browser, as opposed to interrupted: the request is given up, so asking again starts over.
      if (error instanceof DOMException && error.name === 'NotAllowedError') setWanted(false)
      setPlaying(false)
    })
    return () => { stale = true }
  }, [moving])

  const start = (force = false): void => {
    if (!clip) return
    if (!force && frugal()) return
    setFailed(false)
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
      className={cn('pet-frame relative aspect-square overflow-hidden rounded-lg bg-muted', transparentFrame && 'bg-transparent pet-frame-alpha', dimmed && 'opacity-70 grayscale', className)}
      onMouseEnter={() => start()}
      onMouseLeave={() => { if (active) start(); else stop() }}
      onFocus={() => start()}
      onClick={onClick}
      onBlur={stop}
    >
      {clip?.kind === 'image' ? (
        <LuluImage className="absolute inset-0 size-full" src={clip.thumb ?? clip.url} alt={alt} />
      ) : (
        <StillImage className="absolute inset-0 size-full" sources={stills} alt={alt} transparent={transparentFrame} covered={showingAlpha} onStep={(step) => setStillStep(step)} />
      )}
      {moving && <ClipLayer ref={video} src={moving} label={alt} loop onReadyChange={setClipReady} onError={() => { setClipReady(false); if (alpha) setAlphaBroken(true); else setFailed(true) }} />}
      {transparentFrame && <span aria-hidden className="pet-ground" />}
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
  portraitFallback,
  alt,
  transparent,
  className,
  onTap,
  token = 0,
}: {
  clip?: MediaClip
  portrait?: string | null
  alt: string
  portraitFallback?: string | null
  className?: string
  onTap?: () => void
  /** Transparent art: no plate behind it, and a faint ground shadow. */
  transparent?: boolean
  /** Bumped by the caller to restart the same clip. */
  token?: number
}) {
  const video = useRef<HTMLVideoElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const [paused, setPaused] = useState(() => frugal())
  const [ended, setEnded] = useState(false)
  const [failed, setFailed] = useState(false)
  const [alphaBroken, setAlphaBroken] = useState(false)
  const [stillStep, setStillStep] = useState(0)
  const [clipReady, setClipReady] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const once = clip !== undefined && !/^(idle|working)/.test(clip.name)
  const showVideo = visible && !failed && !!clip && clip.kind !== 'image' && (!paused || ended)
  const alphaSrc = clip ? alphaUrl(clip) : null
  const alpha = !!alphaSrc && !alphaBroken
  const src = clip ? (alpha ? alphaSrc! : clip.url) : ''
  const stills = [
    ...new Set(
      (alpha ? [portrait, clip?.portrait, portraitFallback, clip?.poster] : [clip?.poster, clip?.portrait, portrait, portraitFallback]).filter(
        (one): one is string => !!one,
      ),
    ),
  ]
  const showingAlpha = showVideo && alpha && clipReady
  const transparentFrame = clip ? (showingAlpha || (alpha && !failed && stillStep === 0)) : !!transparent && stillStep === 0

  useEffect(() => {
    if (token > 0) {
      setPaused(false)
      setEnded(false)
      setFailed(false)
      setAlphaBroken(false)
      setStillStep(0)
    }
  }, [token])

  useEffect(() => {
    setFailed(false)
    setEnded(false)
    setAlphaBroken(false)
    setStillStep(0)
  }, [clip?.url, portrait, portraitFallback])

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

  // Ended keeps the element mounted on its last frame; replay starts from zero.
  useEffect(() => {
    if (!showVideo || ended) return
    const node = video.current
    if (!node) return
    node.muted = true
    node.currentTime = 0
    void node.play().catch(() => setPaused(true))
  }, [src, showVideo, ended, attempt, token])

  const replay = (): void => {
    setPaused(false)
    setEnded(false)
    setFailed(false)
    setAlphaBroken(false)
    setStillStep(0)
    setAttempt((value) => value + 1)
  }

  return (
    <div
      ref={box}
      className={cn('pet-frame relative aspect-square overflow-hidden rounded-xl bg-muted', transparentFrame && 'bg-transparent pet-frame-alpha', onTap && 'cursor-pointer', className)}
      onClick={() => {
        if (paused) return replay()
        setAttempt((value) => value + 1)
        onTap?.()
      }}
    >
      {clip?.kind === 'image' ? (
        <LuluImage className="absolute inset-0 size-full" src={clip.thumb ?? clip.url} alt={alt} onError={() => setFailed(true)} />
      ) : (
        <StillImage className="absolute inset-0 size-full" sources={stills} alt={alt} transparent={transparentFrame} covered={showingAlpha} reset={attempt + token} onStep={(step) => setStillStep(step)} />
      )}
      {showVideo && (
        <ClipLayer
          key={`${src}-${attempt}-${token}`}
          ref={video}
          src={src}
          label={alt}
          loop={!once}
          onReadyChange={setClipReady}
          onError={() => { setClipReady(false); if (alpha) setAlphaBroken(true); else setFailed(true) }}
          onEnded={() => { setEnded(true); setPaused(true) }}
        />
      )}
      {transparentFrame && <span aria-hidden className="pet-ground" />}
      {failed && (
        <div className="absolute inset-x-0 bottom-0 z-[2] flex items-center justify-between gap-2 bg-muted/80 px-2 py-1.5 text-xs text-muted-foreground backdrop-blur-[1px]">
          <span className="min-w-0">{clip?.kind === 'image' ? '画面加载失败' : '短片加载失败'}</span>
          <button type="button" className="shrink-0 rounded-md border bg-background px-2.5 py-1 text-xs whitespace-nowrap text-foreground" onClick={(event) => { event.stopPropagation(); replay() }}>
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
            if (paused) return replay()
            setPaused(true)
            setEnded(true)
          }}
        >
          {paused ? <Play className="size-4" /> : <Pause className="size-4" />}
        </button>
      )}
      {paused && !failed && clip && clip.kind !== 'image' && !ended && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <span className="grid size-12 place-items-center rounded-full bg-background/70 text-foreground">
            <Play className="size-6" />
          </span>
        </div>
      )}
    </div>
  )
}
