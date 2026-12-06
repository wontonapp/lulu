import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api } from '@/lib/api'
import type { Memory, Profile } from '@/lib/types'

const profileKey = ['profile'] as const
const memoriesKey = ['memories'] as const

export function useProfile() {
  return useQuery({
    queryKey: profileKey,
    queryFn: () => api<{ profile: Profile }>('/api/profile'),
  })
}

export function useSaveProfile() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (change: Partial<Profile>) => api<{ profile: Profile }>('/api/profile', { method: 'PATCH', body: change }),
    onSuccess: (body) => client.setQueryData(profileKey, body),
  })
}

export function useMemories() {
  return useQuery({
    queryKey: memoriesKey,
    queryFn: () => api<{ enabled: boolean; memories: Memory[] }>('/api/memories'),
  })
}

export function useUpdateMemory() {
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
    mutationFn: (scope?: 'about_me' | 'agent') => api<unknown>('/api/memories', { method: 'DELETE', query: scope ? { scope } : undefined }),
    onSettled: () => void client.invalidateQueries({ queryKey: memoriesKey }),
  })
}
