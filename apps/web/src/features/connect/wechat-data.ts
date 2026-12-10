import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api } from '@/lib/api'
import { useLive } from '@/features/events/live'
import type { LoginView, WechatView } from '@/lib/types'

const key = ['wechat'] as const

export function useWechat() {
  const live = useLive()
  return useQuery({
    queryKey: key,
    queryFn: () => api<WechatView>('/api/wechat'),
    refetchInterval: live ? false : (query) => (query.state.data?.login ? 1500 : 60_000),
    retry: false,
  })
}

export function useStartWechat() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api<{ login: LoginView }>('/api/wechat/link', { method: 'POST' }),
    onSettled: () => void client.invalidateQueries({ queryKey: key }),
  })
}

export function useRebindWechat() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api<{ login: LoginView }>('/api/wechat/rebind', { method: 'POST' }),
    onSettled: () => void client.invalidateQueries({ queryKey: key }),
  })
}

export function useSubmitPin() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { id: string; pin: string }) => api<{ login: LoginView }>(`/api/wechat/link/${input.id}/pin`, { method: 'POST', body: { pin: input.pin } }),
    onSettled: () => void client.invalidateQueries({ queryKey: key }),
  })
}

export function useCancelLogin() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api<{ cancelled: boolean }>(`/api/wechat/link/${id}`, { method: 'DELETE' }),
    onSettled: () => void client.invalidateQueries({ queryKey: key }),
  })
}

export function useDisconnectWechat() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api<{ disconnected: boolean }>('/api/wechat', { method: 'DELETE' }),
    onSettled: () => void client.invalidateQueries({ queryKey: key }),
  })
}

export function useSetWechatNotify() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { notify?: boolean; notifyAgent?: boolean }) => api<{ link: WechatView['link'] }>('/api/wechat', { method: 'PATCH', body: input }),
    onSettled: () => void client.invalidateQueries({ queryKey: key }),
  })
}
