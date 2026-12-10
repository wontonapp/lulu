import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api } from '@/lib/api'
import type { Memory, Profile } from '@/lib/types'

const profileKey = ['profile'] as const
const memoriesKey = ['memories'] as const

export type MemoryScope = 'about_me' | 'agent' | 'heard'

export interface MemoryPageBody {
  enabled: boolean
  memories: Memory[]
  next: string | null
  total: number
}

export function useProfile(enabled = true) {
  return useQuery({
    queryKey: profileKey,
    queryFn: () => api<{ profile: Profile }>('/api/profile'),
    enabled,
  })
}

export function useSaveProfile() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (change: Partial<Profile>) => api<{ profile: Profile }>('/api/profile', { method: 'PATCH', body: change }),
    onSuccess: (body) => client.setQueryData(profileKey, body),
  })
}

export function useMemoryFeed(scope: MemoryScope, query: string) {
  return useInfiniteQuery({
    queryKey: [...memoriesKey, scope, 'feed', query],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      api<MemoryPageBody>(`/api/memories?scope=${scope}&limit=50${query === '' ? '' : `&q=${encodeURIComponent(query)}`}${pageParam === null ? '' : `&before=${encodeURIComponent(pageParam)}`}`),
    getNextPageParam: (last) => last.next,
  })
}

export function useMemories(enabled = true) {
  return useQuery({
    queryKey: memoriesKey,
    queryFn: () => api<{ enabled: boolean; memories: Memory[] }>('/api/memories'),
    enabled,
  })
}

export function useSaveMemory() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { id: string; text: string }) => api<unknown>(`/api/memories/${encodeURIComponent(input.id)}`, { method: 'PATCH', body: { text: input.text } }),
    onSettled: () => void client.invalidateQueries({ queryKey: memoriesKey }),
  })
}

export function useDeleteMemory() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api<unknown>(`/api/memories/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSettled: () => void client.invalidateQueries({ queryKey: memoriesKey }),
  })
}

export function useClearMemories() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (scope: MemoryScope) => api<unknown>('/api/memories', { method: 'DELETE', query: { scope } }),
    onSettled: () => void client.invalidateQueries({ queryKey: memoriesKey }),
  })
}

export type { Memory }
