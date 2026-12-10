import type { AnalyticsEventName, PropsOf } from '@cellar/shared'

import { ROUTES, routeToRegex } from '@/routes'

interface ClientEvent {
  name: string
  props?: Record<string, string | number | boolean>
  path: string
  at: number
}

const BATCH = 20
const queue: ClientEvent[] = []
let listening = false

function routeScore(path: string): number {
  let score = 0
  for (const seg of path.split('/').filter(Boolean)) {
    if (seg === '*') score -= 2
    else if (seg.startsWith(':')) score += 3
    else score += 10
  }
  return score
}

/** What an address outside every route is reported as: never the address itself, which can carry names. Starts with `/` because the server drops a path that does not. */
const UNKNOWN_ROUTE = '/*'

const ROUTE_MATCHERS = [...ROUTES]
  .sort((a, b) => routeScore(b.path) - routeScore(a.path))
  .map((route) => ({ path: route.path, pattern: routeToRegex(route.path) }))

/** The route pattern, so task/page ids and nested paths do not leak or split one page into thousands. */
export function routePattern(pathname: string): string {
  // The router matches `/t/abc/` as `/t/abc`; left on, the slash would send a static page to a wildcard route.
  const path = pathname.replace(/\/+$/, '') || (pathname.startsWith('/') ? '/' : pathname)
  for (const route of ROUTE_MATCHERS) {
    if (route.path === path || route.pattern.test(path)) return route.path
  }
  return UNKNOWN_ROUTE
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
