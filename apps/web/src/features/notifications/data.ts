import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { useLive } from '@/features/events/live'

import { api } from '@/lib/api'
import type { Notification } from '@/lib/types'

import { playNotify } from './sound'

const RINGS: Record<string, true> = { task_done: true, task_failed: true, task_waiting_user: true }

export const notificationsKey = ['notifications'] as const
const SEEN_KEY = 'atelier.notifications.seen'

export function useNotifications() {
  const live = useLive()
  return useQuery({
    queryKey: notificationsKey,
    queryFn: () => api<{ unread: number; notifications: Notification[] }>('/api/notifications', { query: { limit: 50 } }),
    refetchInterval: live ? false : 10_000,
  })
}

export function useMarkNotificationsRead() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (ids?: string[]) => api<{ unread: number }>('/api/notifications/read', { method: 'POST', body: ids ? { ids } : {} }),
    onSettled: () => void client.invalidateQueries({ queryKey: notificationsKey }),
  })
}

/**
 * Chime and browser notifications for new task events. The page only gets a
 * system notification when it is not in front, or when the user is reading a
 * different task; the chime always plays unless muted.
 */
export function useBrowserNotifications(items: Notification[] | undefined, activeTaskId: string | null, onOpen: (taskId: string) => void): void {
  useEffect(() => {
    if (!items || items.length === 0) return
    let seen: string[] = []
    try {
      const parsed = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '[]') as unknown
      if (Array.isArray(parsed)) seen = parsed.filter((id): id is string => typeof id === 'string')
    } catch {
      seen = []
    }
    const fresh = items.filter((item) => !item.read && !seen.includes(item.id))
    if (fresh.length === 0) return
    localStorage.setItem(SEEN_KEY, JSON.stringify([...fresh.map((item) => item.id), ...seen].slice(0, 200)))
    if (fresh.some((item) => RINGS[item.kind])) playNotify()
    if (typeof window.Notification === 'undefined' || window.Notification.permission !== 'granted') return
    const focused = document.hasFocus()
    for (const item of fresh) {
      if (focused && item.taskId === activeTaskId) continue
      const notice = new window.Notification(item.title, { body: item.body, tag: item.id })
      notice.onclick = () => {
        window.focus()
        if (item.taskId) onOpen(item.taskId)
        else window.location.href = '/scheduled'
      }
    }
  }, [items, activeTaskId, onOpen])
}

export async function requestNotificationPermission(): Promise<boolean> {
  if (typeof Notification === 'undefined') return false
  if (Notification.permission === 'granted') return true
  return (await Notification.requestPermission()) === 'granted'
}
