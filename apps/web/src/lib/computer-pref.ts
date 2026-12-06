import { useSyncExternalStore } from 'react'

/** Panel visibility on this device; collapsed unless the user opened it. */
export const COMPUTER_PANEL_KEY = 'atelier.computer-panel'

const listeners = new Set<() => void>()
let cached: string | null | undefined

function read(): string {
  if (cached === undefined) {
    try {
      cached = window.localStorage.getItem(COMPUTER_PANEL_KEY)
    } catch {
      cached = null
    }
  }
  return cached === 'open' ? 'open' : 'closed'
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (event: StorageEvent): void => {
    if (event.key !== COMPUTER_PANEL_KEY) return
    cached = undefined
    listener()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function setComputerOpen(open: boolean): void {
  cached = open ? 'open' : 'closed'
  try {
    window.localStorage.setItem(COMPUTER_PANEL_KEY, cached)
  } catch {
    // Private mode: the module value still applies this session.
  }
  for (const listener of listeners) listener()
}

export function useComputerOpen(): boolean {
  return useSyncExternalStore(subscribe, read, () => 'closed') === 'open'
}
