/** Paths the edge answers itself (API, health, preview hosts); the SW must let them through. */
export const NAVIGATE_FALLBACK_DENYLIST = [/^\/api\//, /^\/healthz$/, /^\/p\//, /^\/s\//, /^\/star-pull\//]
