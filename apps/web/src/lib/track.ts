import type { AnalyticsEventName, PropsOf } from '@cellar/shared'

import { ROUTES } from '@/routes'

interface ClientEvent {
  name: string
  props?: Record<string, string | number | boolean>
  path: string
  at: number
}

const BATCH = 20
const queue: ClientEvent[] = []
let listening = false

/** The route pattern, so task/page ids do not split one page into thousands. */
export function routePattern(pathname: string): string {
  for (const route of ROUTES) {
    if (route.path === pathname) return route.path
    const pattern = new RegExp(`^${route.path.replaceAll(/:[^/]+/g, '[^/]+')}$`)
    if (pattern.test(pathname)) return route.path
  }
  return pathname
}

function send(events: ClientEvent[]): void {
  const body = JSON.stringify({ events: events.map(({ name, props, path, at }) => ({ name, props, path, at })) })
  try {
    if (navigator.sendBeacon?.('/api/track', new Blob([body], { type: 'application/json' }))) return
  } catch {
    // Fall through to keepalive fetch.
  }
  void fetch('/api/track', { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true }).catch(() => undefined)
}

export function flushTrack(): void {
  if (queue.length === 0) return
  send(queue.splice(0))
}

/** Fire-and-forget: failures never touch the user's operation. */
export function track<N extends AnalyticsEventName>(name: N, props: PropsOf<N>, path = routePattern(location.pathname)): void {
  queue.push({ name, props: props as Record<string, string | number | boolean>, path, at: Date.now() })
  if (queue.length >= BATCH) flushTrack()
  if (listening) return
  listening = true
  // No timer: only a full batch or the page going away sends.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushTrack()
  })
  window.addEventListener('pagehide', flushTrack)
}
