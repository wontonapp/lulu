import { useQuery } from '@tanstack/react-query'

import { api } from '@/lib/api'

export interface PushState {
  publicKey: string
  subscribed: number
  reachable: boolean
  /** Another channel (webhook, WeChat) or a push subscription already reaches the reader. */
  any: boolean
}

export const pushKey = ['push'] as const

export function usePushState() {
  return useQuery({
    queryKey: pushKey,
    queryFn: () => api<PushState>('/api/push'),
    retry: false,
    staleTime: 30_000,
  })
}

export function pushSupported(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && typeof Notification !== 'undefined'
}

function decodeKey(base64: string): Uint8Array<ArrayBuffer> {
  const padded = `${base64}${'='.repeat((4 - (base64.length % 4)) % 4)}`.replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(padded)
  const bytes = new Uint8Array(new ArrayBuffer(raw.length))
  for (let index = 0; index < raw.length; index++) bytes[index] = raw.charCodeAt(index)
  return bytes
}

/** The dev PWA plugin serves its worker at a virtual path; production is /sw.js. */
async function ensureServiceWorker(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration()
  if (existing) return existing
  return navigator.serviceWorker.register(import.meta.env.DEV ? '/dev-sw.js?dev-sw' : '/sw.js', { scope: '/' })
}

/** Permission → service worker → subscription → server. Must run from a click. */
export async function enablePush(publicKey: string): Promise<void> {
  if (typeof window !== 'undefined' && !window.isSecureContext) throw new Error('这个地址需要 https 才能开通知')
  if (!pushSupported()) throw new Error('这个浏览器不支持推送')
  const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission()
  if (permission !== 'granted') throw new Error('浏览器没有允许通知')
  const registration = await ensureServiceWorker()
  await navigator.serviceWorker.ready
  const subscription =
    (await registration.pushManager.getSubscription()) ??
    (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: decodeKey(publicKey) }))
  await api('/api/push', { method: 'POST', body: subscription.toJSON() })
}
export async function disablePush(): Promise<void> {
  const registration = await navigator.serviceWorker.getRegistration()
  const subscription = await registration?.pushManager.getSubscription()
  if (subscription) {
    await api('/api/push', { method: 'DELETE', body: { endpoint: subscription.endpoint } }).catch(() => undefined)
    await subscription.unsubscribe()
  }
}
