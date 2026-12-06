import { useQueryClient } from '@tanstack/react-query'
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'

import { overviewKey } from '@/features/agents/data'
import { contactsKey, dmsKey } from '@/features/friends/data'
import { groupsKey } from '@/features/groups/data'
import { notificationsKey } from '@/features/notifications/data'
import { creditsKey, petsKey, potionsKey } from '@/features/pets/data'
import { tasksKey } from '@/features/tasks/queries'
import { streamSse } from '@/lib/sse'

const LiveContext = createContext(false)

/** True while the one user event stream is connected; queries then stop polling. */
export function useLive(): boolean {
  return useContext(LiveContext)
}

/**
 * One SSE per signed-in page. Frames name queries to refetch; a burst
 * (history replay) collapses into one refetch per key. The row stays the
 * truth: `resync` and every reconnect refetch everything.
 */
export function UserEvents({ children }: { children: ReactNode }) {
  const client = useQueryClient()
  const [live, setLive] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    let opened = false
    const pending = new Set<string>()
    let timer: ReturnType<typeof setTimeout> | undefined
    const flush = (): void => {
      timer = undefined
      const keys = [...pending]
      pending.clear()
      for (const key of keys) {
        if (key.startsWith('task:')) {
          void client.invalidateQueries({ queryKey: tasksKey })
          void client.invalidateQueries({ queryKey: ['project-tasks'] })
          void client.invalidateQueries({ queryKey: overviewKey })
          void client.invalidateQueries({ queryKey: ['task', key.slice(5)] })
        } else if (key.startsWith('dm:')) {
          void client.invalidateQueries({ queryKey: dmsKey })
          void client.invalidateQueries({ queryKey: ['dm', key.slice(3)] })
        } else if (key.startsWith('group:')) {
          void client.invalidateQueries({ queryKey: groupsKey })
          void client.invalidateQueries({ queryKey: ['group', key.slice(6)] })
        } else if (key === 'notification') void client.invalidateQueries({ queryKey: notificationsKey })
        else if (key === 'tasks') void client.invalidateQueries({ queryKey: tasksKey })
        else if (key === 'contacts') {
          void client.invalidateQueries({ queryKey: contactsKey })
          void client.invalidateQueries({ queryKey: dmsKey })
        } else if (key === 'dms') void client.invalidateQueries({ queryKey: dmsKey })
        else if (key === 'groups') void client.invalidateQueries({ queryKey: groupsKey })
        else if (key === 'agent') {
          void client.invalidateQueries({ queryKey: overviewKey })
          void client.invalidateQueries({ queryKey: ['agent-activity'] })
        } else if (key === 'activity') void client.invalidateQueries({ queryKey: ['agent-activity'] })
        else if (key === 'quota') {
          void client.invalidateQueries({ queryKey: ['agent-activity'] })
          void client.invalidateQueries({ queryKey: ['usage'] })
          void client.invalidateQueries({ queryKey: creditsKey })
        } else if (key === 'mint' || key === 'pets') {
          void client.invalidateQueries({ queryKey: petsKey })
          void client.invalidateQueries({ queryKey: potionsKey })
          void client.invalidateQueries({ queryKey: ['machines'] })
          void client.invalidateQueries({ queryKey: ['machine'] })
          void client.invalidateQueries({ queryKey: ['opens'] })
          void client.invalidateQueries({ queryKey: ['resale'] })
          void client.invalidateQueries({ queryKey: ['trades'] })
          void client.invalidateQueries({ queryKey: creditsKey })
        } else if (key === 'schedules') void client.invalidateQueries({ queryKey: ['schedules'] })
        else if (key === 'admin') void client.invalidateQueries({ queryKey: ['admin'] })
      }
    }
    const mark = (key: string): void => {
      pending.add(key)
      timer ??= setTimeout(flush, 50)
    }
    void streamSse({
      url: '/api/events',
      signal: controller.signal,
      onOpen: () => {
        setLive(true)
        if (opened) void client.invalidateQueries()
        opened = true
      },
      onError: () => setLive(false),
      onFrame: (frame) => {
        if (frame.event === 'resync') {
          void client.invalidateQueries()
          return
        }
        try {
          const parsed = JSON.parse(frame.data) as { kind?: unknown; payload?: { taskId?: unknown; groupId?: unknown } }
          const kind = typeof parsed.kind === 'string' ? parsed.kind : ''
          if (kind === 'task' && typeof parsed.payload?.taskId === 'string') mark(`task:${parsed.payload.taskId}`)
          else if (kind === 'dm' && typeof parsed.payload?.taskId === 'string') mark(`dm:${parsed.payload.taskId}`)
          else if (kind === 'group' && typeof parsed.payload?.groupId === 'string') mark(`group:${parsed.payload.groupId}`)
          else if (kind !== '') mark(kind)
        } catch {
          // Keepalive or malformed frame.
        }
      },
    })
    return () => {
      controller.abort()
      clearTimeout(timer)
      setLive(false)
    }
  }, [client])

  return <LiveContext.Provider value={live}>{children}</LiveContext.Provider>
}
