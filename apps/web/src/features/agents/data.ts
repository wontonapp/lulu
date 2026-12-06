import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'

import { useLive } from '@/features/events/live'
import { api } from '@/lib/api'

import type { AgentPet, AgentProfile, AgentSettings, SideChat } from './model'

export interface WirePet {
  id: string
  name: string
  portrait: string | null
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
  unread: number
  frames?: string[]
}

export interface WireChat {
  id: string
  kind: 'side' | 'task'
  title: string | null
  status: string
  unread: boolean
  updatedAt: string
}

/** `[id, kind, title, status, updatedAt, unread]`; lists ship tuples, not objects. */
export type WireChatTuple = [string, WireChat['kind'], string | null, string, string, boolean]

export interface WireOverview {
  agent: WireAgent
  chats: (WireChatTuple | WireChat)[]
  tasks: (WireChatTuple | WireChat)[]
  /** Totals behind the capped lists; anything above the length arrives later. */
  chatCount?: number
  taskCount?: number
}

const encodeChat = (chat: WireChat): WireChatTuple => [chat.id, chat.kind, chat.title, chat.status, chat.updatedAt, chat.unread]

/** Tuples are the current wire shape; objects still arrive from tabs opened before a deploy. */
const decodeChat = (row: WireChatTuple | WireChat): WireChat =>
  Array.isArray(row)
    ? { id: row[0], kind: row[1], title: row[2], status: row[3], updatedAt: row[4], unread: row[5] }
    : row

export function toProfile(agent: WireAgent | undefined, clips: AgentProfile['clips'] = []): AgentProfile | null {
  if (!agent) return null
  const pet: AgentPet | null = agent.pet ? { ...agent.pet } : null
  return {
    name: agent.name,
    persona: agent.persona,
    state: (agent.state as AgentProfile['state']) ?? 'unknown',
    tool: (agent.tool as AgentProfile['tool']) ?? null,
    target: null,
    reaction: (agent.reaction as AgentProfile['reaction']) ?? null,
    activePet: pet,
    activePetId: agent.activePetId,
    clips,
    portrait: pet?.portrait ?? null,
    portraitSmall: pet?.portraitSmall ?? null,
    unread: agent.unread,
    mainChatId: agent.mainChatId,
    frames: agent.frames ?? [],
  }
}

export const overviewKey = ['agent-overview'] as const

/**
 * The sidebar needs every old chat eventually, but not before the first paint.
 * One extra request fills the lists once `/api/agent` has answered; no polling.
 */
export function useAgentRest(): void {
  const client = useQueryClient()
  const overview = useQuery({
    queryKey: overviewKey,
    queryFn: () => api<WireOverview>('/api/agent'),
    staleTime: 10_000,
    select: (body: WireOverview) => (body.chatCount ?? body.chats.length) + (body.taskCount ?? body.tasks.length) - body.chats.length - body.tasks.length,
  })
  // A boolean, not the count: paging changes the count and must not restart the loop.
  const needed = (overview.data ?? 0) > 0
  useEffect(() => {
    if (!needed) return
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
  }, [needed, client])
}

export function useAgent() {
  const live = useLive()
  return useQuery({
    queryKey: overviewKey,
    queryFn: () => api<WireOverview>('/api/agent'),
    select: (body: WireOverview) => body.agent,
    staleTime: 10_000,
    refetchInterval: live ? false : 30_000,
  })
}

export function useAgentChats() {
  return useQuery({
    queryKey: overviewKey,
    queryFn: () => api<WireOverview>('/api/agent'),
    staleTime: 10_000,
    select: (body: WireOverview): SideChat[] =>
      body.chats.map((chat) => decodeChat(chat)).map((chat) => ({
        id: chat.id,
        title: chat.title || '',
        at: chat.updatedAt,
        status: chat.status,
        unread: chat.unread,
      })),
  })
}

export function useAgentTasks() {
  return useQuery({
    queryKey: overviewKey,
    queryFn: () => api<WireOverview>('/api/agent'),
    staleTime: 10_000,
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


export interface WireCheck {
  enabled: boolean
  perDay: number
  window: string
  list: string
}

export function useAgentCheck() {
  return useQuery({
    queryKey: ['agent-check'],
    queryFn: () => api<WireCheck>('/api/agent/check'),
  })
}

export function useUpdateAgentCheck() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (patch: Partial<WireCheck>) => api<WireCheck>('/api/agent/check', { method: 'PATCH', body: patch }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['agent-check'] }),
  })
}

export interface WireActivityStep {
  kind: string
  target: { kind: 'domain' | 'file' | 'connector'; value?: string; name?: string } | null
  at: string
}

export interface WireActivity {
  roundId: string | null
  state: string
  steps: WireActivityStep[]
  tasks: { id: string; title: string; status: string; progress: number }[]
  batch: { total: number; done: number } | null
  quota: { rule: string; period: 'hour' | 'day' | 'week'; limit: number; used: number; resetsAt: string; paused: boolean } | null
  updatedAt: string
}

export function useAgentActivity(enabled: boolean) {
  const live = useLive()
  return useQuery({
    queryKey: ['agent-activity'],
    queryFn: () => api<WireActivity>('/api/agent/activity'),
    enabled,
    refetchInterval: enabled && !live ? 5_000 : false,
  })
}
