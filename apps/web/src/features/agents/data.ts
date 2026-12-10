import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { overviewKey } from '@/lib/query-keys'
import { useEffect } from 'react'

import { useLive } from '@/features/events/live'
import { api } from '@/lib/api'
import { useCacheVerified } from '@/lib/query-cache'

import type { AgentPet, AgentProfile, AgentSettings, SideChat } from './model'

export { overviewKey } from '@/lib/query-keys'

export interface WirePet {
  id: string
  name: string
  portrait: string | null
  portraitFallback?: string | null
  transparentPortrait?: boolean
  portraitSmall: string | null
}

export interface WireAgent {
  mainChatId: string
  name: string
  persona: string
  activePetId: string | null
  pet: WirePet | null
  state: string
  tool: string | null
  reaction: string | null
  unread: boolean
  /** Unread DMs, group messages and contact requests, for the phone tab badge. */
  unreadMessages?: number
  frames?: string[]
}

export interface WireChat {
  id: string
  kind: 'side' | 'task'
  title: string | null
  status: string
  errorCategory?: string | null
  unread: boolean
  updatedAt: string
  pinned?: boolean
}

/** `[id, kind, title, status, updatedAt, unread, errorCategory, pinned]`; lists ship tuples, not objects. */
export type WireChatTuple = [string, WireChat['kind'], string | null, string, string, boolean, string | null, boolean]

export interface WireOverview {
  agent: WireAgent
  chats: (WireChatTuple | WireChat)[]
  tasks: (WireChatTuple | WireChat)[]
  /** Totals behind the capped lists; anything above the length arrives later. */
  chatCount?: number
  taskCount?: number
}

export const encodeChat = (chat: WireChat): WireChatTuple => [chat.id, chat.kind, chat.title, chat.status, chat.updatedAt, chat.unread, chat.errorCategory ?? null, chat.pinned === true]

/** Tuples are the current wire shape; objects still arrive from tabs opened before a deploy. */
export const decodeChat = (row: WireChatTuple | WireChat): WireChat =>
  Array.isArray(row)
    ? { id: row[0], kind: row[1], title: row[2], status: row[3], updatedAt: row[4], unread: row[5], errorCategory: row[6] ?? null, pinned: row[7] === true }
    : row

export function toProfile(agent: WireAgent | undefined, clips: AgentProfile['clips'] = []): AgentProfile | null {
  if (!agent) return null
  const pet: AgentPet | null = agent.pet ? { ...agent.pet } : null
  return {
    name: agent.name,
    persona: agent.persona,
    state: (agent.state as AgentProfile['state']) ?? 'idle',
    tool: (agent.tool as AgentProfile['tool']) ?? null,
    target: null,
    reaction: (agent.reaction as AgentProfile['reaction']) ?? null,
    activePet: pet,
    activePetId: agent.activePetId,
    clips,
    portrait: pet?.portrait ?? null,
    portraitSmall: pet?.portraitSmall ?? null,
    portraitFallback: pet?.portraitFallback ?? null,
    transparentPortrait: pet?.transparentPortrait,
    unread: agent.unread ? 1 : 0,
    mainChatId: agent.mainChatId,
    frames: agent.frames ?? [],
  }
}


/**
 * The sidebar needs every old chat eventually, but not before the first paint.
 * One extra request fills the lists once `/api/agent` has answered; no polling.
 */
export function useAgentRest(enabled = true): void {
  const verified = useCacheVerified()
  const client = useQueryClient()
  const overview = useQuery({
    queryKey: overviewKey,
    queryFn: () => api<WireOverview>('/api/agent'),
    staleTime: 10_000,
    enabled: enabled && verified,
    select: (body: WireOverview) => (body.chatCount ?? body.chats.length) + (body.taskCount ?? body.tasks.length) - body.chats.length - body.tasks.length,
  })
  // A boolean, not the count: paging changes the count and must not restart the loop.
  const needed = (overview.data ?? 0) > 0
  useEffect(() => {
    if (!enabled || !verified || !needed) return
    let cancelled = false
    const PAGE = 500
    const merge = (first: WireChat[], then: WireChat[]): WireChat[] => {
      const seen = new Set(first.map((chat) => chat.id))
      return [...first, ...then.filter((chat) => !seen.has(chat.id))]
    }
    const pull = async (): Promise<void> => {
      let offset = 0
      for (;;) {
        const body = await api<{ chats: (WireChatTuple | WireChat)[]; tasks: (WireChatTuple | WireChat)[] }>(
          '/api/agent/all',
          { query: { limit: PAGE, offset } },
        )
        if (cancelled) return
        client.setQueryData<WireOverview>(overviewKey, (old) =>
          old
            ? {
                ...old,
                chats: merge(old.chats.map(decodeChat), body.chats.map(decodeChat)).map(encodeChat),
                tasks: merge(old.tasks.map(decodeChat), body.tasks.map(decodeChat)).map(encodeChat),
              }
            : old,
        )
        if (body.chats.length < PAGE && body.tasks.length < PAGE) return
        offset += PAGE
      }
    }
    void pull().catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [enabled, verified, needed, client])
}

export function useAgent(enabled = true) {
  const live = useLive()
  const verified = useCacheVerified()
  return useQuery({
    queryKey: overviewKey,
    queryFn: () => api<WireOverview>('/api/agent'),
    select: (body: WireOverview) => body.agent,
    staleTime: 10_000,
    enabled: enabled && verified,
    refetchInterval: live ? false : 30_000,
  })
}

export const toSide = (chat: WireChat): SideChat => ({
  id: chat.id,
  title: chat.title || '',
  at: chat.updatedAt,
  status: chat.status,
  unread: chat.unread,
  pinned: chat.pinned === true,
})

/** Pinned first, then newest; the same order the server lists them in, kept after a local change. */
export function orderSides(rows: SideChat[]): SideChat[] {
  return [...rows].sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.at ?? '').localeCompare(a.at ?? ''))
}

export function useAgentChats(enabled = true) {
  const verified = useCacheVerified()
  return useQuery({
    queryKey: overviewKey,
    queryFn: () => api<WireOverview>('/api/agent'),
    staleTime: 10_000,
    enabled: enabled && verified,
    select: (body: WireOverview): SideChat[] => orderSides(body.chats.map((chat) => toSide(decodeChat(chat)))),
  })
}

export function useAgentTasks(enabled = true) {
  const verified = useCacheVerified()
  return useQuery({
    queryKey: overviewKey,
    queryFn: () => api<WireOverview>('/api/agent'),
    staleTime: 10_000,
    enabled: enabled && verified,
    select: (body: WireOverview) => body.tasks.map((row) => decodeChat(row)),
  })
}

export function useCreateSideChat() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api<{ chat: WireChat }>('/api/agent/chats', { method: 'POST', body: {} }),
    onSuccess: () => void client.invalidateQueries({ queryKey: overviewKey }),
  })
}

export function useUpdateAgent() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (patch: Partial<AgentSettings> & { activePetId?: string | null }) => api<unknown>('/api/agent', { method: 'PATCH', body: patch }),
    onSuccess: () => void client.invalidateQueries({ queryKey: overviewKey }),
  })
}


export interface WireHeartbeat {
  enabled: boolean
  quietHours: string
  list: string
  intervalMinutes: number
}

export function useAgentHeartbeat() {
  return useQuery({
    queryKey: ['agent-heartbeat'],
    queryFn: () => api<WireHeartbeat>('/api/agent/heartbeat'),
  })
}

export function useUpdateAgentHeartbeat() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (patch: Partial<WireHeartbeat>) => api<WireHeartbeat>('/api/agent/heartbeat', { method: 'PATCH', body: patch }),
    // The answer is the whole saved value; keeping it here leaves no moment where a switch shows the old side.
    onSuccess: (saved) => client.setQueryData(['agent-heartbeat'], saved),
  })
}

export type WireActivityStep = import('@cellar/shared').ActivityStep
type ActivityBatch = import('@cellar/shared').ActivityBatch

/** The capsule line for a batch; a task waiting for an answer is not being worked on. */
export function batchText(batch: Pick<ActivityBatch, 'working' | 'waiting'>): string | null {
  if (batch.working > 0) return `正在处理 ${batch.working} 个任务${batch.waiting > 0 ? `，${batch.waiting} 个等你` : ''}`
  return batch.waiting > 0 ? `${batch.waiting} 个任务等你` : null
}

export interface WireActivity {
  roundId: string | null
  state: string
  steps: WireActivityStep[]
  tasks: { id: string; title: string; status: string; progress: number }[]
  batch: ActivityBatch | null
  quota: { rule: string; period: 'hour' | 'day' | 'week'; limit: number; used: number; resetsAt: string; paused: boolean } | null
  context: { used: number; window: number } | null
  updatedAt: string
}

export function useAgentActivity(enabled: boolean) {
  const live = useLive()
  const verified = useCacheVerified()
  return useQuery({
    queryKey: ['agent-activity'],
    queryFn: () => api<WireActivity>('/api/agent/activity'),
    enabled: enabled && verified,
    // Tool calls arrive by SSE; the slow tick only refreshes quota while idle.
    refetchInterval: enabled && !live ? 30_000 : false,
  })
}
