import { useSyncExternalStore } from 'react'

import { useMe } from '@/features/auth/session'

/** Local-only display preference; not synced to the profile. */
export const SHOW_TOOL_DETAILS_KEY = 'atelier.show-tool-details'

const listeners = new Set<() => void>()
let cached: string | null | undefined

function read(): string | null {
  if (cached === undefined) {
    try {
      cached = window.localStorage.getItem(SHOW_TOOL_DETAILS_KEY)
    } catch {
      cached = null
    }
  }
  return cached
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (event: StorageEvent): void => {
    if (event.key !== SHOW_TOOL_DETAILS_KEY) return
    cached = undefined
    listener()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function setShowToolDetails(value: boolean): void {
  cached = value ? '1' : '0'
  try {
    window.localStorage.setItem(SHOW_TOOL_DETAILS_KEY, cached)
  } catch {
    // Private mode without storage: the module value still applies this session.
  }
  for (const listener of listeners) listener()
}

/** Default is collapsed; admins keep the old, detailed view unless they opt out. */
export function resolveShowToolDetails(stored: string | null, role: string | undefined): boolean {
  if (stored === '1') return true
  if (stored === '0') return false
  return role === 'admin'
}

export function useShowToolDetails(): boolean {
  const me = useMe()
  const stored = useSyncExternalStore(subscribe, read, () => null)
  return resolveShowToolDetails(stored, me.data?.role)
}
