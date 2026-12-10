import { useQueryClient } from '@tanstack/react-query'
import { contactsKey, creditsKey, dmsKey, groupsKey, notificationsKey, overviewKey, petsKey, potionsKey, styleKey, tasksKey } from '@/lib/query-keys'
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'

import { clearStream, noteStream } from '@/lib/network'
import { useCacheOwner, useCacheRestored, useCacheVerified } from '@/lib/query-cache'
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
  const verified = useCacheVerified()
  const owner = useCacheOwner()
  const restored = useCacheRestored()
  const [live, setLive] = useState(false)

  useEffect(() => {
    if (!verified) {
      setLive(false)
      return
    }
    const controller = new AbortController()
    let revalidated = false
    let wasDown = false
    let connected = false
    let stopped = false
    let nudge: ((immediate?: boolean) => void) | null = null
    const pending = new Set<string>()
    let timer: ReturnType<typeof setTimeout> | undefined
    let hiddenAt = 0
    const wake = (): void => {
      // A parked phone may have missed more than the event ring holds.
      if (hiddenAt === 0 || Date.now() - hiddenAt < 60_000) return
      hiddenAt = 0
      void client.invalidateQueries()
    }
    const reconnecting = (): void => {
      wasDown = true
      noteStream('user', 'reconnecting')
      setLive(false)
      client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, staleTime: 0 } })
    }
    const onOffline = (): void => {
      if (stopped) return
      connected = false
      nudge?.()
      reconnecting()
    }
    const onOnline = (): void => {
      if (stopped) return
      if (!connected) nudge?.(true)
      wake()
    }
    const onVisible = (): void => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now()
        return
      }
      if (stopped) return
      if (!connected) nudge?.(true)
      wake()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('offline', onOffline)
    window.addEventListener('online', onOnline)
    type Target = { queryKey: readonly unknown[]; refetchType?: 'all'; skipEmpty?: boolean }
    const dirty = new Map<string, Target>()
    const invalidate = (target: Target): void => {
      void client.invalidateQueries({ queryKey: target.queryKey, exact: true, ...(target.refetchType ? { refetchType: target.refetchType } : {}) }, { cancelRefetch: false })
    }
    const refresh = (target: Target): void => {
      for (const query of client.getQueryCache().findAll({ queryKey: target.queryKey })) {
        const exact = { queryKey: query.queryKey, ...(target.refetchType ? { refetchType: target.refetchType } : {}) }
        if (query.state.fetchStatus === 'fetching') {
          if (target.skipEmpty && query.state.data === undefined) continue
          const before = dirty.get(query.queryHash)
          dirty.set(query.queryHash, { ...exact, ...(before?.refetchType === 'all' || exact.refetchType === 'all' ? { refetchType: 'all' as const } : {}) })
        } else {
          invalidate(exact)
        }
      }
    }
    const refreshAll = (skipEmpty = false): void => refresh({ queryKey: [], ...(skipEmpty ? { skipEmpty: true } : {}) })
    // A restored snapshot has just sent its own first reads; do not add a
    // second one after those land.
    const refreshQuiet = (): void => {
      for (const query of client.getQueryCache().findAll({ queryKey: [] })) {
        void client.invalidateQueries({ queryKey: query.queryKey, exact: true }, { cancelRefetch: false })
      }
    }
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      const hash = event.query.queryHash
      if (event.type === 'removed') {
        dirty.delete(hash)
        return
      }
      if (event.type !== 'updated' || event.query.state.fetchStatus !== 'idle') return
      const target = dirty.get(hash)
      if (!target) return
      dirty.delete(hash)
      invalidate(target)
    })
    const flush = (): void => {
      timer = undefined
      const keys = [...pending]
      pending.clear()
      const wanted = new Map<string, Target>()
      const want = (queryKey: readonly unknown[], refetchType?: 'all'): void => {
        const id = JSON.stringify(queryKey)
        const before = wanted.get(id)
        wanted.set(id, { queryKey, ...(before?.refetchType === 'all' || refetchType === 'all' ? { refetchType: 'all' as const } : {}) })
      }
      for (const key of keys) {
        if (key.startsWith('task:')) {
          want(tasksKey)
          want(['project-tasks'])
          want(overviewKey)
          const id = key.slice(5)
          const main = client.getQueryData<{ agent?: { mainChatId?: string } }>(overviewKey)?.agent?.mainChatId
          const readable = id === main && client.getQueryCache().find({ queryKey: ['task', id] })?.options.queryFn !== undefined
          want(['task', id], readable ? 'all' : undefined)
          want(['round-history', id])
        } else if (key.startsWith('dm:')) {
          want(dmsKey)
          want(overviewKey)
          want(['dm', key.slice(3)])
        } else if (key.startsWith('group:')) {
          want(groupsKey)
          want(overviewKey)
          want(['group', key.slice(6)])
        } else if (key === 'safety') want(['safety-digest'])
        else if (key === 'notification') want(notificationsKey)
        else if (key === 'tasks') want(tasksKey)
        else if (key.startsWith('face:')) want(['group-face', key.slice(5)])
        else if (key === 'wechat') {
          want(['wechat'])
          want(['connect'])
        } else if (key === 'style') {
          // Done, failed, or cleared because its skill went away; the skill pages say whether they are the style.
          want(styleKey)
          want(['connect'])
        } else if (key === 'channels') want(['channels'])
        else if (key === 'contacts') {
          want(contactsKey)
          want(dmsKey)
          want(overviewKey)
        } else if (key === 'dms') {
          want(dmsKey)
          want(overviewKey)
        } else if (key === 'groups') {
          want(groupsKey)
          want(overviewKey)
        }
        else if (key === 'agent') {
          want(overviewKey)
          want(['agent-activity'])
        } else if (key === 'activity') want(['agent-activity'])
        else if (key === 'quota') {
          want(['agent-activity'])
          want(['usage'])
          want(creditsKey)
        } else if (key === 'mint' || key === 'pets') {
          want(petsKey)
          want(potionsKey)
          want(['machines'])
          want(['machine'])
          want(['opens'])
          want(['resale'])
          want(['trades'])
          want(creditsKey)
        } else if (key === 'schedules') want(['schedules'])
        else if (key === 'admin') want(['admin'])
        else if (key === 'boot') refreshAll(true)
        else if (key === 'connectors') {
          want(['connectors'])
          want(['onboarding-guide'])
        } else if (key === 'style') want(['speech-style'])
      }
      for (const target of wanted.values()) refresh(target)
    }
    const mark = (key: string): void => {
      pending.add(key)
      timer ??= setTimeout(flush, 50)
    }
    void streamSse({
      url: '/api/events',
      signal: controller.signal,
      nudgeDelayMs: 3_000,
      onOpen: () => {
        connected = true
        noteStream('user', 'live')
        setLive(true)
        // Live rows carry changes; re-reading every screen on focus is waste.
        client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, staleTime: 30_000 } })
        if (wasDown) {
          wasDown = false
          refreshAll()
        } else if (restored && !revalidated) {
          revalidated = true
          refreshQuiet()
        }
      },
      onConnection: (close) => { nudge = close },
      onError: (failure) => {
        connected = false
        // 401/403/404 stop retrying; a bar would spin forever on them.
        const status = (failure as { status?: number }).status
        if (status !== undefined && [401, 403, 404].includes(status)) {
          stopped = true
          nudge = null
          clearStream('user')
        }
        else noteStream('user', 'reconnecting')
        setLive(false)
        wasDown = true
        client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, staleTime: 0 } })
      },
      onFrame: (frame) => {
        if (frame.event === 'evicted') {
          stopped = true
          nudge = null
          clearStream('user')
          setLive(false)
          client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, staleTime: 0 } })
          return true
        }
        if (frame.event === 'resync') {
          refreshAll()
          return
        }
        try {
          const parsed = JSON.parse(frame.data) as { kind?: unknown; payload?: { taskId?: unknown; groupId?: unknown; code?: unknown } }
          const kind = typeof parsed.kind === 'string' ? parsed.kind : ''
          if (kind === 'restart') { nudge?.(); return }
          if (kind === 'task' && typeof parsed.payload?.taskId === 'string') mark(`task:${parsed.payload.taskId}`)
          else if (kind === 'dm' && typeof parsed.payload?.taskId === 'string') mark(`dm:${parsed.payload.taskId}`)
          else if (kind === 'group' && typeof parsed.payload?.groupId === 'string') mark(`group:${parsed.payload.groupId}`)
          else if (kind === 'face' && typeof parsed.payload?.code === 'string') mark(`face:${parsed.payload.code}`)
          else if (kind !== '') mark(kind)
        } catch {
          // Keepalive or malformed frame.
        }
      },
    })
    return () => {
      controller.abort()
      nudge = null
      clearStream('user')
      clearTimeout(timer)
      client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, staleTime: 0 } })
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('online', onOnline)
      unsubscribe()
      setLive(false)
    }
  }, [client, verified, owner, restored])

  return <LiveContext.Provider value={live}>{children}</LiveContext.Provider>
}
