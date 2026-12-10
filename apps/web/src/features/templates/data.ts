import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api } from '@/lib/api'
import { useCacheVerified } from '@/lib/query-cache'
import type { Template } from '@/lib/types'

export const templatesKey = ['templates'] as const

export function useTemplates() {
  const verified = useCacheVerified()
  return useQuery({
    queryKey: templatesKey,
    enabled: verified,
    queryFn: async () => (await api<{ templates: Template[] }>('/api/templates')).templates,
    staleTime: 60_000,
  })
}

export function useUseTemplate() {
  return useMutation({
    mutationFn: (id: string) => api<unknown>(`/api/templates/${encodeURIComponent(id)}/use`, { method: 'POST', body: {} }),
  })
}

export function useSaveTaskTemplate() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ taskId, ...body }: { taskId: string; title: string; description?: string; public?: boolean }) =>
      api<{ template: Template }>(`/api/tasks/${encodeURIComponent(taskId)}/template`, { method: 'POST', body }),
    onSuccess: () => void client.invalidateQueries({ queryKey: templatesKey }),
  })
}
