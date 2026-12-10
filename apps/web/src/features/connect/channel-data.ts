import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api } from '@/lib/api'
import { useLive } from '@/features/events/live'
import type { ChannelView } from '@/lib/types'

const key = ['channels'] as const

export function useChannels() {
  const live = useLive()
  return useQuery({
    queryKey: key,
    queryFn: () => api<{ channels: ChannelView[] }>('/api/channels'),
    refetchInterval: live ? false : (query) => (query.state.data?.channels.some((channel) => channel.state === 'connecting' || channel.state === 'reconnecting' || (channel.code !== null && channel.bound === null)) ? 2_500 : 30_000),
    retry: false,
  })
}

export function useChannelCode() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (channel: ChannelView['channel']) => api<{ code: string; expiresAt: number }>(`/api/channels/${channel}/code`, { method: 'POST' }),
    onSettled: () => void client.invalidateQueries({ queryKey: key }),
  })
}

export function useUnbindChannel() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (channel: ChannelView['channel']) => api<{ unbound: boolean }>(`/api/channels/${channel}`, { method: 'DELETE' }),
    onSettled: () => void client.invalidateQueries({ queryKey: key }),
  })
}

export function useReconnectChannel() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (channel: ChannelView['channel']) => api<{ channels: ChannelView[] }>(`/api/channels/${channel}/reconnect`, { method: 'POST' }),
    onSettled: () => void client.invalidateQueries({ queryKey: key }),
  })
}
