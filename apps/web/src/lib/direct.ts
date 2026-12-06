/**
 * Office fast lane: heavy traffic may go straight to the LAN name, guarded by
 * Chrome's Local Network Access permission and a short ticket (no cookie).
 * Everything else in the app keeps using the relay origin.
 */
import { api } from './api'

export interface DirectConfig {
  app: string
  preview: string
  box: string
}

export type DirectStatus = 'idle' | 'unconfigured' | 'ask' | 'denied' | 'probing' | 'ready' | 'unavailable' | 'off'

interface DirectState {
  status: DirectStatus
  reason: string | null
  config: DirectConfig | null
}

const PROBE_MS = 1_500
const TICKET_SLACK_MS = 60_000
const RETRY_MS = 60_000
const DECISION_KEY = 'atelier.direct.decision'

let state: DirectState = { status: 'idle', reason: null, config: null }
const listeners = new Set<() => void>()
const tickets = new Map<string, { ticket: string; expiresAt: number }>()
let permission: PermissionStatus | null = null
let retryTimer: ReturnType<typeof setTimeout> | null = null
let started = false

const set = (next: Partial<DirectState>): void => {
  state = { ...state, ...next }
  for (const listener of listeners) listener()
}

export const directState = (): DirectState => state

export function subscribeDirect(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const decision = (): string | null => {
  try {
    return localStorage.getItem(DECISION_KEY)
  } catch {
    return null
  }
}

const remember = (value: 'on' | 'off'): void => {
  try {
    localStorage.setItem(DECISION_KEY, value)
  } catch {
    // Storage off: the decision lasts for this page only.
  }
}

/** Status line copy for the account menu. */
export function directLabel(current: DirectState): string {
  switch (current.status) {
    case 'ready':
      return '连接：公司内直连'
    case 'unavailable':
      return `连接：经中转（直连不可用：${current.reason ?? '探测失败'}）`
    case 'denied':
      return '连接：经中转（浏览器禁用了局域网访问）'
    case 'off':
      return '连接：经中转（已关掉直连）'
    case 'ask':
      return '连接：经中转（公司内可开启直连）'
    case 'unconfigured':
      return '连接：经中转'
    default:
      return '连接：经中转'
  }
}

export async function probe(): Promise<boolean> {
  const config = state.config
  if (!config) return false
  set({ status: 'probing', reason: null })
  if (retryTimer) clearTimeout(retryTimer)
  try {
    const response = await fetch(`${config.app}/api/direct/ping`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(PROBE_MS),
      mode: 'cors',
    })
    const body = (await response.json()) as { box?: string }
    if (!response.ok || body.box !== config.box) throw new Error('盒子标识不一致')
    set({ status: 'ready', reason: null })
    return true
  } catch (error) {
    const copy = error instanceof Error && error.name === 'TimeoutError' ? '超时' : '连不上'
    markUnavailable(copy)
    return false
  }
}

export function noteDirectFailure(reason: string): void {
  markUnavailable(reason)
}

function markUnavailable(reason: string): void {
  tickets.clear()
  set({ status: 'unavailable', reason })
  if (retryTimer) clearTimeout(retryTimer)
  retryTimer = setTimeout(() => {
    if (state.status === 'unavailable') void probe()
  }, RETRY_MS)
}

/** Retry early when the network changes. */
function watchNetwork(): void {
  const again = (): void => {
    if (state.status === 'unavailable') void probe()
  }
  window.addEventListener('online', again)
  window.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') again()
  })
}

export async function startDirect(): Promise<void> {
  if (started) return
  started = true
  let configured: DirectConfig | null = null
  try {
    const data = await api<{ direct?: DirectConfig }>('/api/config')
    configured = data.direct ?? null
  } catch {
    configured = null
  }
  if (!configured) {
    set({ status: 'unconfigured' })
    return
  }
  set({ config: configured })
  watchNetwork()
  const saved = decision()
  if (saved === 'off') return set({ status: 'off' })
  try {
    permission = await navigator.permissions.query({ name: 'local-network' as PermissionName })
    permission.addEventListener('change', () => {
      if (!permission) return
      if (permission.state === 'denied') set({ status: 'denied' })
      else if (permission.state === 'granted') void probe()
      else if (!decision()) set({ status: 'ask' })
    })
  } catch {
    // Safari, Firefox and older Chrome have no LNA: just try.
    permission = null
  }
  if (permission?.state === 'granted' || (!permission && saved === null)) {
    await probe()
  } else if (permission?.state === 'denied') {
    set({ status: 'denied' })
  } else if (permission?.state === 'prompt') {
    set({ status: saved === null ? 'ask' : saved === 'off' ? 'off' : 'ask' })
  }
}

/** Called from the card button; the click is what opens the browser prompt. */
export async function enableDirect(): Promise<void> {
  remember('on')
  const ok = await probe()
  if (!ok) set({ reason: state.reason })
}

export function disableDirect(): void {
  remember('off')
  tickets.clear()
  if (retryTimer) clearTimeout(retryTimer)
  set({ status: 'off', reason: null })
}

async function ticket(taskId: string): Promise<string | null> {
  const config = state.config
  if (!config) return null
  const cached = tickets.get(taskId)
  if (cached && cached.expiresAt - Date.now() > TICKET_SLACK_MS) return cached.ticket
  try {
    const body = await api<{ ticket: string; expiresAt: string }>('/api/direct/ticket', {
      method: 'POST',
      body: taskId ? { taskId } : {},
    })
    const expiresAt = Date.parse(body.expiresAt)
    tickets.set(taskId, { ticket: body.ticket, expiresAt })
    return body.ticket
  } catch {
    return null
  }
}

/** Direct URL for a heavy endpoint, or the relay-relative one. */
export async function directUrl(path: string, taskId: string): Promise<string> {
  const config = state.config
  if (state.status !== 'ready' || !config) return path
  const value = await ticket(taskId)
  if (!value) return path
  return `${config.app}${path}${path.includes('?') ? '&' : '?'}ticket=${encodeURIComponent(value)}`
}

/**
 * Runs a heavy request: direct first, and on any fast-lane failure retries the
 * same request on the relay once and parks the fast lane for a minute.
 */
export async function directFetch(path: string, taskId: string, init: RequestInit = {}): Promise<Response> {
  const config = state.config
  if (state.status === 'ready' && config) {
    const value = await ticket(taskId)
    if (value) {
      try {
        const response = await fetch(`${config.app}${path}`, {
          ...init,
          credentials: 'omit',
          headers: { ...(init.headers ?? {}), 'x-zing-ticket': value },
          mode: 'cors',
        })
        if (response.ok || response.status < 500) return response
        throw new Error(`直连 ${response.status}`)
      } catch (error) {
        markUnavailable(error instanceof Error && error.message ? error.message : '请求失败')
      }
    }
  }
  return fetch(path, init)
}

/** Opens a deliverable through the fast lane when it is up. */
export async function directDownload(path: string, taskId: string): Promise<string> {
  // An empty task id only yields a `user:` ticket, which the deliverable route
  // refuses; the same-origin path is the honest answer.
  if (!taskId) return path
  const config = state.config
  if (state.status !== 'ready' || !config) return path
  const value = await ticket(taskId)
  if (!value) return path
  return `${config.app}${path}${path.includes('?') ? '&' : '?'}ticket=${encodeURIComponent(value)}`
}

/** Preview host switch; the path signature survives the host change. */
export function directPreview(url: string): string {
  const config = state.config
  if (state.status !== 'ready' || !config) return url
  try {
    const target = new URL(url, window.location.origin)
    return target.pathname.startsWith('/p/') ? `${config.preview}${target.pathname}${target.search}` : url
  } catch {
    return url
  }
}
