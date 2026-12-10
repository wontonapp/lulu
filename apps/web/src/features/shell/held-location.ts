import { useEffect, useState } from 'react'
import { useLocation, type Location } from 'react-router'

import { isLoaded, whenLoaded, type Loader } from '@/lib/retryable'

/** A wait shorter than this shows nothing: the next page is simply there. */
const QUIET_MS = 300

/**
 * The location to paint. Opening a page whose code has not been downloaded
 * yet keeps the page the user is on until that code arrives, then swaps in
 * one pass; swapping at once would blank the whole screen behind the same
 * eyes the app boots with, which reads as a reload. `waiting` turns on once
 * the wait is long enough to need a sign. A failed download lets the location
 * through, so the page's own boundary can say what went wrong.
 */
export function useHeldLocation(codeFor: (pathname: string) => Loader[]): { location: Location; waiting: boolean } {
  const location = useLocation()
  const [settled, setSettled] = useState(location)
  const [waiting, setWaiting] = useState(false)
  const pending = settled.key === location.key ? [] : codeFor(location.pathname).filter((load) => !isLoaded(load))
  const held = pending.length > 0

  useEffect(() => {
    if (!held) {
      setSettled(location)
      setWaiting(false)
      return
    }
    let live = true
    const timer = window.setTimeout(() => live && setWaiting(true), QUIET_MS)
    void Promise.all(codeFor(location.pathname).map(whenLoaded)).then(() => {
      if (!live) return
      setSettled(location)
      setWaiting(false)
    })
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [codeFor, held, location])

  return { location: held ? settled : location, waiting: held && waiting }
}
