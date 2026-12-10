import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { notificationPath } from '@cellar/shared'
import { notificationsKey } from '@/lib/query-keys'
import { useCallback, useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { useLive } from '@/features/events/live'

import { api } from '@/lib/api'
import { useCacheVerified } from '@/lib/query-cache'
import type { Notification } from '@/lib/types'

import { playNotify } from './sound'

export { notificationsKey } from '@/lib/query-keys'

const RINGS: Record<string, true> = { task_done: true, task_failed: true, task_waiting_user: true }
/** The four conversations' own notices already show up there. */
export const CONVERSATION_NOTICE = new Set(['dm_message', 'group_message', 'owner_ask', 'owner_safety'])

const SEEN_KEY = 'atelier.notifications.seen'

export function useNotifications(enabled = true) {
  const live = useLive()
  const verified = useCacheVerified()
  return useQuery({
    enabled: enabled && verified,
    queryKey: notificationsKey,
    queryFn: () => api<{ unread: number; notifications: Notification[] }>('/api/notifications', { query: { limit: 50 } }),
    refetchInterval: live ? false : 10_000,
  })
}

/**
 * A conversation shows its own unread count, so the notice list keeps what
 * no conversation shows: trades, bounties, friend requests, being removed
 * from a group. The server picks them, so a busy chat cannot push them out
 * of the page it returns.
 */
export function useNotices(): { items: Notification[]; unread: number } {
  const live = useLive()
  const verified = useCacheVerified()
  const feed = useQuery({
    enabled: verified,
    queryKey: [...notificationsKey, 'system'],
    queryFn: () => api<{ unread: number; notifications: Notification[] }>('/api/notifications', { query: { limit: 50, scope: 'system' } }),
    refetchInterval: live ? false : 10_000,
  })
  return { items: feed.data?.notifications ?? [], unread: feed.data?.unread ?? 0 }
}

/** No ids marks every system notice read; the conversations keep their own counts. */
export function useMarkNoticesRead() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (ids?: string[]) => api<{ unread: number }>('/api/notifications/read', { method: 'POST', body: ids ? { ids } : { scope: 'system' } }),
    onSettled: () => void client.invalidateQueries({ queryKey: notificationsKey }),
  })
}

/**
 * Chime and browser notifications for new task events. The page only gets a
 * system notification when it is not in front, or when the user is reading a
 * different task; the chime always plays unless muted.
 */
export function useBrowserNotifications(items: Notification[] | undefined, currentPath: string, onOpen: (path: string) => void): void {
  useEffect(() => {
    if (!items || items.length === 0) return
    let seen: string[] = []
    try {
      const parsed = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '[]') as unknown
      if (Array.isArray(parsed)) seen = parsed.filter((id): id is string => typeof id === 'string')
    } catch {
      seen = []
    }
    const fresh = items.filter((item) => !item.read && !seen.includes(item.id) && !CONVERSATION_NOTICE.has(item.kind) && !(item.groupId && item.kind === 'usage_paused'))
    if (fresh.length === 0) return
    localStorage.setItem(SEEN_KEY, JSON.stringify([...fresh.map((item) => item.id), ...seen].slice(0, 200)))
    if (fresh.some((item) => RINGS[item.kind])) playNotify()
    if (typeof window.Notification === 'undefined' || window.Notification.permission !== 'granted') return
    const focused = document.hasFocus()
    for (const item of fresh) {
      const path = notificationPath(item.target)
      if (focused && path !== null && path === currentPath) continue
      const notice = new window.Notification(item.title, { body: item.body, tag: item.id })
      notice.onclick = () => {
        window.focus()
        onOpen(path ?? '/notifications')
      }
    }
  }, [items, currentPath, onOpen])
}

export async function requestNotificationPermission(): Promise<boolean> {
  if (typeof Notification === 'undefined') return false
  if (Notification.permission === 'granted') return true
  return (await Notification.requestPermission()) === 'granted'
}


/** One mount inside the signed-in shell so every page rings and clicks the same way. */
export function BrowserNotifications(): null {
  const navigate = useNavigate()
  const location = useLocation()
  const feed = useNotifications()
  const onOpen = useCallback((path: string) => navigate(path), [navigate])
  useBrowserNotifications(feed.data?.notifications, location.pathname + location.search, onOpen)
  return null
}
