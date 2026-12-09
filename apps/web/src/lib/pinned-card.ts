import { useSyncExternalStore } from 'react'

/** The one card this device keeps in the phone tab bar. */
const PIN_KEY = 'lulu.pinned-card'
const HINT_KEY = 'lulu.pin-hint-seen'

const listeners = new Set<() => void>()

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

/** False when the browser refuses storage (private mode): nothing changed, and the caller must not say it did. */
function write(key: string, value: string | null): boolean {
  try {
    if (value === null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, value)
  } catch {
    return false
  }
  for (const listener of listeners) listener()
  return true
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (event: StorageEvent): void => {
    if (event.key === PIN_KEY || event.key === null) listener()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function usePinnedId(): string | null {
  return useSyncExternalStore(subscribe, () => read(PIN_KEY), () => null)
}

/** Pinning a second card replaces the first: the bar has room for one. `failed` when it could not be kept. */
export function togglePinned(id: string): 'pinned' | 'unpinned' | 'failed' {
  const pinned = read(PIN_KEY) !== id
  if (!write(PIN_KEY, pinned ? id : null)) return 'failed'
  return pinned ? 'pinned' : 'unpinned'
}

export function pinHintSeen(): boolean {
  return read(HINT_KEY) === '1'
}

export function markPinHintSeen(): void {
  write(HINT_KEY, '1')
}
