import { useSyncExternalStore } from 'react'

/** Chrome/Edge fire this; Safari never does, so it gets written steps instead. */
interface InstallPromptEvent extends Event {
  prompt(): Promise<void>
}

let deferred: InstallPromptEvent | null = null
const listeners = new Set<() => void>()

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault()
    deferred = event as InstallPromptEvent
    for (const listener of listeners) listener()
  })
  window.addEventListener('appinstalled', () => {
    deferred = null
    for (const listener of listeners) listener()
  })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function read(): boolean {
  return deferred !== null
}

export function useInstallPrompt(): boolean {
  return useSyncExternalStore(subscribe, read, () => false)
}

export function installed(): boolean {
  if (typeof window === 'undefined') return false
  if (window.matchMedia('(display-mode: standalone)').matches) return true
  return (navigator as Navigator & { standalone?: boolean }).standalone === true
}

export type InstallHint = 'ios' | 'mac' | null

/** Which written instructions fit this browser (both are Safari on Apple hardware). */
export function installHint(): InstallHint {
  if (typeof navigator === 'undefined') return null
  const ua = navigator.userAgent
  const apple = /Macintosh|iPhone|iPad|iPod/.test(ua)
  if (!apple) return null
  if (/iPhone|iPad|iPod/.test(ua)) return 'ios'
  // iPadOS 13+ in desktop mode reports Macintosh but has touch points.
  if (navigator.maxTouchPoints > 1) return 'ios'
  return 'mac'
}

export async function promptInstall(): Promise<void> {
  await deferred?.prompt()
  deferred = null
  for (const listener of listeners) listener()
}
