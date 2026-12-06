import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api } from '@/lib/api'

export interface ModelInfo {
  id: string
  contextWindow: number
  maxOutput: number
}

export interface ProviderView {
  id: string
  name: string
  baseUrl: string
  hint: string
  createdAt: number
  models: ModelInfo[]
}

const modelsKey = ['models'] as const

export function useModels() {
  return useQuery({
    queryKey: modelsKey,
    queryFn: () => api<{ providers: ProviderView[]; choice: { providerId: string; model: string } | null; allowNets: string[] }>('/api/models'),
  })
}

export function useAddProvider() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { name: string; baseUrl: string; key: string }) =>
      api<{ provider: ProviderView; models: { id: string; contextWindow?: number }[] }>('/api/models/providers', { method: 'POST', body: input, timeoutMs: 60_000 }),
    onSettled: () => void client.invalidateQueries({ queryKey: modelsKey }),
  })
}

export function useTestProvider() {
  return useMutation({
    mutationFn: (id: string) => api<{ models: { id: string; contextWindow?: number }[] }>(`/api/models/providers/${id}/test`, { method: 'POST', timeoutMs: 60_000 }),
  })
}

export function useRemoveProvider() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api<{ removed: boolean }>(`/api/models/providers/${id}`, { method: 'DELETE' }),
    onSettled: () => void client.invalidateQueries({ queryKey: modelsKey }),
  })
}

export function useChooseModel() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { providerId: string; model: string; contextWindow?: number; maxOutput?: number } | null) =>
      input ? api<unknown>('/api/models/choice', { method: 'PUT', body: input }) : api<unknown>('/api/models/choice', { method: 'DELETE' }),
    onSettled: () => void client.invalidateQueries({ queryKey: modelsKey }),
  })
}

export function useAllowNets() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (nets: string) => api<{ nets: string[]; bad: string[] }>('/api/admin/model-nets', { method: 'PUT', body: { nets } }),
    onSettled: () => void client.invalidateQueries({ queryKey: modelsKey }),
  })
}

export function useSetModelLimits() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { providerId: string; model: string; contextWindow?: number; maxOutput?: number }) =>
      api<{ limits: { contextWindow: number; maxOutput: number } }>('/api/models/limits', { method: 'PUT', body: input }),
    onSettled: () => void client.invalidateQueries({ queryKey: modelsKey }),
  })
}
