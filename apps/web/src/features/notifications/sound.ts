import { useSyncExternalStore } from 'react'

/** Notification sound on this device; on unless muted. */
const KEY = 'atelier.sound'
const listeners = new Set<() => void>()
let cached: string | null | undefined
let audio: HTMLAudioElement | null = null

function read(): string {
  if (cached === undefined) {
    try {
      cached = window.localStorage.getItem(KEY)
    } catch {
      cached = null
    }
  }
  return cached === 'off' ? 'off' : 'on'
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function setSoundEnabled(enabled: boolean): void {
  cached = enabled ? 'on' : 'off'
  try {
    window.localStorage.setItem(KEY, cached)
  } catch {
    // Private mode: the module value still applies this session.
  }
  for (const listener of listeners) listener()
}

export function useSoundEnabled(): boolean {
  return useSyncExternalStore(subscribe, read, () => 'on') === 'on'
}

/** Plays the notification chime; a blocked autoplay is not an error. */
export function playNotify(): void {
  if (read() === 'off' || typeof Audio === 'undefined') return
  audio ??= new Audio('/task-complete.mp3')
  audio.currentTime = 0
  void audio.play().catch(() => undefined)
}
