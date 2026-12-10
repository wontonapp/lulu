import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { useLive } from '@/features/events/live'
import { api } from '@/lib/api'
import type { Schedule } from '@/lib/types'

export const schedulesKey = ['schedules'] as const

export function useSchedules() {
  const live = useLive()
  return useQuery({
    queryKey: schedulesKey,
    queryFn: async () => (await api<{ schedules: Schedule[] }>('/api/schedules')).schedules,
    refetchInterval: live ? false : 30_000,
  })
}

export function useCreateSchedule() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { prompt: string; title?: string; cron: string; timezone: string; sourceTaskId?: string; once?: boolean }) =>
      api<{ schedule: Schedule }>('/api/schedules', { method: 'POST', body: input }),
    onSuccess: () => void client.invalidateQueries({ queryKey: schedulesKey }),
  })
}

export function useUpdateSchedule() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; status?: 'active' | 'paused'; title?: string; prompt?: string; cron?: string; timezone?: string; once?: boolean }) =>
      api<{ schedule: Schedule }>(`/api/schedules/${encodeURIComponent(id)}`, { method: 'PATCH', body }),
    onSettled: () => void client.invalidateQueries({ queryKey: schedulesKey }),
  })
}

export function useRunSchedule() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api<{ taskId: string }>(`/api/schedules/${encodeURIComponent(id)}/run`, { method: 'POST', body: {} }),
    onSettled: () => void client.invalidateQueries({ queryKey: schedulesKey }),
  })
}

export function useDeleteSchedule() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api<unknown>(`/api/schedules/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSettled: () => void client.invalidateQueries({ queryKey: schedulesKey }),
  })
}
