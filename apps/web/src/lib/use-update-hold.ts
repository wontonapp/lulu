import { useLayoutEffect } from 'react'

const holds = new Set<symbol>()

function sync(): void {
  document.documentElement.dataset.sending = holds.size > 0 ? 'true' : ''
  window.dispatchEvent(new Event('atelier:dictation'))
}

/** Synchronous hold for work that starts between renders; release in `finally`. */
export function acquireUpdateHold(): () => void {
  const id = Symbol()
  holds.add(id)
  sync()
  return () => {
    holds.delete(id)
    sync()
  }
}

/** Keeps a waiting service worker from reloading while a send or picked file is in flight. */
export function useUpdateHold(active: boolean): void {
  useLayoutEffect(() => active ? acquireUpdateHold() : undefined, [active])
}
