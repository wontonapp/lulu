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
  zone: string
  hint: string
  createdAt: number
  models: ModelInfo[]
}

const modelsKey = ['models'] as const

export function useModels() {
  return useQuery({
    queryKey: modelsKey,
    queryFn: () => api<{ enabled: boolean; providers: ProviderView[]; choice: { providerId: string; model: string } | null }>('/api/models'),
  })
}

export interface PresetView {
  id: string
  name: string
  kind: string
  zones: { id: string; name: string }[]
  defaultZone: string
  added: boolean
}

export function usePresets(enabled: boolean) {
  return useQuery({
    queryKey: ['model-presets'],
    queryFn: () => api<{ presets: PresetView[] }>('/api/models/presets'),
    enabled,
  })
}

export function useAddProvider() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { preset?: string; zone?: string; name?: string; baseUrl?: string; key: string }) =>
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

export function useSetModelLimits() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { providerId: string; model: string; contextWindow?: number; maxOutput?: number }) =>
      api<{ limits: { contextWindow: number; maxOutput: number } }>('/api/models/limits', { method: 'PUT', body: input }),
    onSettled: () => void client.invalidateQueries({ queryKey: modelsKey }),
  })
}
