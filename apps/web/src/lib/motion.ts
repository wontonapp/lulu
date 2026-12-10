import { useSyncExternalStore } from 'react'

/** Local-only; `off` / `on` are the user's own choice, absent means follow the system. */
export const MOTION_KEY = 'atelier.motion'

const QUERY = '(prefers-reduced-motion: reduce)'
const listeners = new Set<() => void>()

// Every icon reads this on each render, so the answer lives in module state and
// is recomputed only when the choice or the system setting actually changes.
let started = false
let choice: 'on' | 'off' | null | undefined
let system: MediaQueryList | null = null
let reduced = false

function resolve(): void {
  if (choice === undefined) {
    try {
      const value = window.localStorage.getItem(MOTION_KEY)
      choice = value === 'on' || value === 'off' ? value : null
    } catch {
      choice = null
    }
  }
  reduced = choice ? choice === 'off' : system?.matches === true
  // CSS and the Tailwind motion variants read this attribute and nothing else.
  const next = reduced ? 'reduced' : 'full'
  if (document.documentElement.dataset.motion !== next) document.documentElement.dataset.motion = next
}

function changed(): void {
  resolve()
  for (const listener of listeners) listener()
}

function onStorage(event: StorageEvent): void {
  // A null key is storage being cleared.
  if (event.key !== null && event.key !== MOTION_KEY) return
  choice = undefined
  changed()
}

/** Safe to call from anywhere and more than once. */
export function initMotion(): void {
  if (started || typeof window === 'undefined') return
  started = true
  system = typeof window.matchMedia === 'function' ? window.matchMedia(QUERY) : null
  system?.addEventListener?.('change', changed)
  window.addEventListener('storage', onStorage)
  resolve()
}

export function isReducedMotion(): boolean {
  initMotion()
  return reduced
}

export function setMotionEnabled(enabled: boolean): void {
  initMotion()
  choice = enabled ? 'on' : 'off'
  try {
    window.localStorage.setItem(MOTION_KEY, choice)
  } catch {
    // Without storage the choice still holds for this page.
  }
  changed()
}

function subscribe(listener: () => void): () => void {
  initMotion()
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, isReducedMotion, () => false)
}

/**
 * True only when the user turned motion off themselves. A system "reduce motion"
 * alone does not count: the 3D machine scene reads that itself and shortens its moves.
 */
export function useMotionTurnedOff(): boolean {
  return useSyncExternalStore(subscribe, () => {
    initMotion()
    return choice === 'off'
  }, () => false)
}

/** Kubai's own runtime reads only the system preference; with trigger `none` it attaches nothing, so icons stay still. */
export function useIconTrigger(): 'parent' | 'none' {
  return useReducedMotion() ? 'none' : 'parent'
}
