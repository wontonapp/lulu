/**
 * A deployment removed a hashed chunk the open page still asks for. The page
 * runs an old service-worker shell, so retrying the same URL keeps failing:
 * hand over to the waiting worker and reload exactly once. The session marker
 * stops a reload loop when the old shell is served again.
 */
const MARK = 'atelier.chunk-reload'
const CLAIM_MS = 2_000
let inFlight: Promise<boolean> | null = null
let claimedAt = 0
const WINDOW_MS = 60_000

/** A boundary is already showing this failure; do not reload under it. */
export function claimRecovery(): void {
  claimedAt = Date.now()
}

export function recoveryClaimed(): boolean {
  return Date.now() - claimedAt < CLAIM_MS
}

export function forgetRecoveryClaim(): void {
  claimedAt = 0
}

/** A draft would be lost by a reload: text fields and editors with content. */
const TEXT_FIELDS = 'textarea, [contenteditable="true"], input:not([type]), input[type="text"], input[type="search"], input[type="email"], input[type="url"], input[type="tel"], input[type="number"], input[type="password"]'

function hasText(field: Element): boolean {
  if (field instanceof HTMLInputElement) return field.matches(TEXT_FIELDS) && field.value.trim() !== ''
  if (field instanceof HTMLTextAreaElement) return field.value.trim() !== ''
  return field instanceof HTMLElement && field.isContentEditable && (field.textContent ?? '').trim() !== ''
}

export function isTyping(): boolean {
  const active = document.activeElement
  if (active && hasText(active)) return true
  return Array.from(document.querySelectorAll<HTMLElement>(TEXT_FIELDS)).some(hasText)
}

/** Any user state a reload would interrupt: drafts, picked files, sends and dictation. */
export function isPageBusy(): boolean {
  const phase = document.documentElement.dataset.dictating
  return isTyping() || document.documentElement.dataset.sending === 'true' || (phase !== undefined && phase !== '' && phase !== 'error')
}

export function isMissingChunk(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(message)
}

export function recentlyReloaded(): boolean {
  try {
    const at = Number(sessionStorage.getItem(MARK) ?? 0)
    return at > 0 && Date.now() - at < WINDOW_MS
  } catch {
    return false
  }
}

function remember(): void {
  try {
    sessionStorage.setItem(MARK, String(Date.now()))
  } catch {
    // Private mode without storage still reloads; it just cannot remember.
  }
}

function reload(): void {
  remember()
  window.location.reload()
}

/** A 404 or a non-JS body means the deployment really removed the file. */
export async function isStaleChunk(error: unknown): Promise<boolean> {
  const message = error instanceof Error ? error.message : String(error)
  const url = /https?:\/\/[^\s'"()<>]+\.m?js(?:\?[^\s'"()<>]*)?/.exec(message)?.[0]
  if (!url) return false
  const response = await fetch(url, { method: 'HEAD', cache: 'reload' }).catch(() => null)
  if (!response) return false
  if (response.status === 404) return true
  const type = response.headers.get('content-type') ?? ''
  return response.ok && !/javascript|ecmascript/i.test(type)
}

/** True when the page is on its way away (reload), false when it must show an error. */
/** `stale` skips the probe when the caller already saw a 404. */
export async function recoverMissingChunk(error: unknown, stale?: boolean): Promise<boolean> {
  if (inFlight) return inFlight
  inFlight = recover(error, stale)
  try {
    return await inFlight
  } finally {
    inFlight = null
  }
}

async function recover(error: unknown, stale?: boolean): Promise<boolean> {
  if (recentlyReloaded()) return false
  // Packet loss loses the chunk request; only a server-side removal is worth
  // a reload (a reloaded document can be lost too).
  if (stale === undefined ? !(await isStaleChunk(error)) : !stale) return false
  const registration = await navigator.serviceWorker?.getRegistration().catch(() => undefined)
  if (!registration) {
    reload()
    return true
  }
  await registration.update().catch(() => undefined)
  const waiting = registration.waiting
  if (!waiting) {
    // No new worker was found; the server may already carry the file again.
    reload()
    return true
  }
  const settled = Promise.withResolvers<void>()
  const done = (): void => settled.resolve()
  navigator.serviceWorker.addEventListener('controllerchange', done, { once: true })
  waiting.postMessage({ type: 'SKIP_WAITING' })
  await Promise.race([settled.promise, new Promise((resolve) => setTimeout(resolve, 1_500))])
  navigator.serviceWorker.removeEventListener('controllerchange', done)
  reload()
  return true
}
