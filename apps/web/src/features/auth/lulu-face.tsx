import { useEffect, useRef, useState } from 'react'

import { alphaUrl } from '@/features/pets/alpha'
import { useMediaQuery } from '@/hooks/use-media'
import { cn } from '@/lib/utils'

/** Nobody is signed in here, so these are files anyone can fetch, not a pet from the account. */
const POSTER = '/lulu/idle.webp'
// The .mov carries premultiplied colour: WebKit adds a clip's colour to the page behind it
// without scaling by alpha, so a straight-alpha encode shows its hidden backdrop as a square.
// ffmpeg -c:v libvpx-vp9 -i idle.webm -vf format=rgba,premultiply=inplace=1 -c:v hevc_videotoolbox -alpha_quality 0.75 -tag:v hvc1
const CLIP = { alpha: { webm: '/lulu/idle.webm', hevc: '/lulu/idle.mov' } }

/** The form comes first: the clip is not asked for until the page has everything else. */
function usePageLoaded(): boolean {
  const [loaded, setLoaded] = useState(() => typeof document !== 'undefined' && document.readyState === 'complete')
  useEffect(() => {
    if (loaded) return
    const done = (): void => setLoaded(true)
    // The page can finish between the first render and this effect.
    if (document.readyState === 'complete') {
      done()
      return
    }
    window.addEventListener('load', done, { once: true })
    return () => window.removeEventListener('load', done)
  }, [loaded])
  return loaded
}

/** A reader who asked to save data gets the still and nothing more. */
function frugal(): boolean {
  return (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true
}

/** The wide column and the top of the phone form both hold one; only the one on screen plays. */
function useOnScreen(node: React.RefObject<Element | null>): boolean {
  const [on, setOn] = useState(false)
  useEffect(() => {
    if (!node.current) return
    if (typeof IntersectionObserver === 'undefined') {
      setOn(true)
      return
    }
    const watch = new IntersectionObserver((entries) => setOn(entries.some((entry) => entry.isIntersecting)))
    watch.observe(node.current)
    return () => watch.disconnect()
  }, [node])
  return on
}

/**
 * The lulu on the sign-in pages. It opens as the clip's first frame and
 * starts moving once the clip can play; the still is that same frame, so
 * nothing jumps at the switch. A clip that cannot play leaves the still.
 */
export function LuluFace({ className }: { className?: string }) {
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)')
  const loaded = usePageLoaded()
  const box = useRef<HTMLSpanElement>(null)
  const still = useRef<HTMLImageElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const onScreen = useOnScreen(box)
  const [failed, setFailed] = useState(false)
  const [moving, setMoving] = useState(false)
  // The app draws after the load event, so the still gets the line to itself first.
  const [drawn, setDrawn] = useState(false)
  const src = loaded && drawn && onScreen && !reduced && !failed && !frugal() ? alphaUrl(CLIP) : null

  // A cached still can be complete before React attaches onLoad.
  useEffect(() => {
    if (still.current?.complete && still.current.naturalWidth > 0) setDrawn(true)
  }, [])

  useEffect(() => {
    const node = video.current
    if (!src || !node) {
      setMoving(false)
      return
    }
    // React sets the property late; the autoplay rule reads it at play().
    node.muted = true
    let live = true
    const shown = (): void => {
      if (live) setMoving(true)
    }
    // The still goes only after a frame of the clip is on screen.
    // The frame callback is exact but an engine may hold it back for a clip
    // it is not painting yet; the clock moving says the same a little later.
    const frames = 'requestVideoFrameCallback' in node
    const handle = frames ? node.requestVideoFrameCallback(shown) : 0
    const ticked = (): void => {
      if (node.currentTime > 0) shown()
    }
    node.addEventListener('timeupdate', ticked)
    // Low power mode refuses autoplay. A paused clip left over the still
    // would show the system's play button, so the clip goes; leaving the
    // page also rejects the promise, and that is not a refusal.
    const start = (): void => {
      node.play()?.catch(() => {
        if (live && !document.hidden) setFailed(true)
      })
    }
    // Nothing reports a tab going to the background as leaving the screen.
    const visibility = (): void => {
      if (document.hidden) node.pause()
      else start()
    }
    document.addEventListener('visibilitychange', visibility)
    if (!document.hidden) start()
    return () => {
      live = false
      document.removeEventListener('visibilitychange', visibility)
      node.removeEventListener('timeupdate', ticked)
      if (frames) node.cancelVideoFrameCallback(handle)
      node.pause()
      // Safari keeps a hardware decoder for a detached clip until it is emptied.
      node.removeAttribute('src')
      node.load()
    }
  }, [src])

  return (
    <span ref={box} className={cn('relative inline-block', className)}>
      <span aria-hidden className="absolute inset-x-[24%] bottom-[14%] h-[7%] rounded-[50%] bg-foreground opacity-[0.13] blur-md" />
      <img
        src={POSTER}
        alt=""
        aria-hidden
        draggable={false}
        ref={still}
        onLoad={() => setDrawn(true)}
        hidden={moving}
        className="relative size-full select-none dark:brightness-[0.88]"
      />
      {src && (
        <video
          ref={video}
          src={src}
          muted
          loop
          playsInline
          preload="auto"
          disablePictureInPicture
          aria-hidden
          tabIndex={-1}
          // Two see-through edges drawn over each other come out darker.
          className={cn('pointer-events-none absolute inset-0 size-full select-none dark:brightness-[0.88]', !moving && 'opacity-0')}
          onError={() => setFailed(true)}
        />
      )}
    </span>
  )
}
