import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api } from '@/lib/api'
import type { ConnectorTool, ConnectorView, CatalogField } from '@/lib/types'

const connectorsKey = ['connectors'] as const

export interface CatalogView {
  id: string
  title: string
  subtitle: string
  description: string
  docsUrl: string
  license: string
  kind: ConnectorView['kind']
  runtime: string
  permission: string
  domains: string[]
  fields: CatalogField[]
}

export interface PreviewView {
  previewId: string
  name: string
  runtime: string
  permission: string
  domains: string[]
  tools: ConnectorTool[]
  version: string | null
  license: string
  docsUrl: string
  oauth: boolean
  unsupported?: string[]
}

export function useConnectors() {
  return useQuery({
    queryKey: connectorsKey,
    queryFn: () => api<{ connectors: ConnectorView[]; catalog: CatalogView[] }>('/api/connectors'),
  })
}

export function usePreview() {
  return useMutation({
    mutationFn: (input: { catalogId?: string; url?: string; npm?: string; git?: string; fields?: Record<string, string>; oauthId?: string }) =>
      api<PreviewView>('/api/connectors/preview', { method: 'POST', body: input, timeoutMs: 180_000 }),
  })
}

export function useOauthStart() {
  return useMutation({
    mutationFn: (previewId: string) => api<{ authUrl: string }>('/api/connectors/oauth/start', { method: 'POST', body: { previewId } }),
  })
}

export function usePreviewZip() {
  return useMutation({
    mutationFn: (form: FormData) =>
      api<PreviewView>('/api/connectors/preview/skill-zip', { form, method: 'POST' }),
  })
}

export function useInstall() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { previewId: string; name?: string; domains?: string[] }) =>
      api<{ id: string; tools: number; error: { category: string; message: string } | null }>('/api/connectors', { method: 'POST', body: input, timeoutMs: 180_000 }),
    onSettled: () => void client.invalidateQueries({ queryKey: connectorsKey }),
  })
}

export function useConnectorTest() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api<{ ok: boolean; tools: number; error: { category: string; message: string } | null }>(`/api/connectors/${id}/test`, { method: 'POST', timeoutMs: 120_000 }),
    onSettled: () => void client.invalidateQueries({ queryKey: connectorsKey }),
  })
}

export function useRemoveConnector() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api<{ removed: boolean }>(`/api/connectors/${id}`, { method: 'DELETE' }),
    onSettled: () => void client.invalidateQueries({ queryKey: connectorsKey }),
  })
}

export function useChangeSecret() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { id: string; values: Record<string, string> }) =>
      api<{ ok: boolean; error: { category: string; message: string } | null }>(`/api/connectors/${input.id}`, { method: 'PATCH', body: { values: input.values }, timeoutMs: 120_000 }),
    onSettled: () => void client.invalidateQueries({ queryKey: connectorsKey }),
  })
}

export function useSaveDomains() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { id: string; domains: string[] }) =>
      api<{ ok: boolean; domains: string[] }>(`/api/connectors/${input.id}`, { method: 'PATCH', body: { domains: input.domains } }),
    onSettled: () => void client.invalidateQueries({ queryKey: connectorsKey }),
  })
}
export function useToggleConnector() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { id: string; enabled: boolean }) =>
      api<{ connector: ConnectorView }>(`/api/connectors/${input.id}`, { method: 'PATCH', body: { enabled: input.enabled } }),
    onSettled: () => void client.invalidateQueries({ queryKey: connectorsKey }),
  })
}


export function useDiff() {
  return useMutation({
    mutationFn: (id: string) =>
      api<{ toolsAdded: string[]; toolsRemoved: string[]; domains: string[] }>(`/api/connectors/${id}/diff`),
  })
}

export function useUpdateConnector() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api<{ connector: ConnectorView }>(`/api/connectors/${id}/update`, { method: 'POST', timeoutMs: 120_000 }),
    onSettled: () => void client.invalidateQueries({ queryKey: connectorsKey }),
  })
}

export interface MarketItem {
  source: string
  ref: string
  title: string
  subtitle: string
  description: string
  publisher: string
  version: string | null
  license: string
}

export function useMarket(query: string, source: string) {
  return useInfiniteQuery({
    queryKey: ['connectors-market', query, source],
    initialPageParam: '',
    queryFn: ({ pageParam }) =>
      api<{ items: MarketItem[]; nextCursor: string | null; syncing: boolean }>(
        `/api/connectors/market?q=${encodeURIComponent(query)}${source ? `&source=${encodeURIComponent(source)}` : ''}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`,
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  })
}

export function useMarketDetail() {
  return useMutation({
    mutationFn: (input: { source: string; ref: string }) =>
      api<{ item: MarketItem; spec: { kind: string; fields?: CatalogField[]; domains?: string[] } }>(
        `/api/connectors/market/${encodeURIComponent(input.source)}/${input.ref.split('/').map(encodeURIComponent).join('/')}`,
      ),
  })
}
