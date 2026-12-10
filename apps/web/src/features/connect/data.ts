import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'

import { api } from '@/lib/api'
import type { ConnectorView, CatalogField, WechatLinkView } from '@/lib/types'
import { styleKey } from '@/lib/query-keys'
import type { PreviewView } from '@cellar/shared'

const connectorsKey = ['connectors'] as const

function refresh(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: connectorsKey })
  void client.invalidateQueries({ queryKey: ['connect'] })
  // Turning a skill off or removing it can end its speech style.
  void client.invalidateQueries({ queryKey: styleKey })
}

export interface CatalogView {
  id: string
  title: string
  subtitle: string
  description: string
  license: string
  kind: ConnectorView['kind']
  runtime: string
  permission: string
  domains: string[]
  fields: CatalogField[]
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

export function useOauthResume() {
  return useMutation({
    mutationFn: (previewId: string) => api<PreviewView>('/api/connectors/oauth/resume', { method: 'POST', body: { previewId } }),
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
    onSettled: () => refresh(client),
  })
}

export function useConnectorTest() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api<{ ok: boolean; tools: number; error: { category: string; message: string } | null }>(`/api/connectors/${id}/test`, { method: 'POST', timeoutMs: 120_000 }),
    onSettled: () => refresh(client),
  })
}

export function useRemoveConnector() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api<{ removed: boolean }>(`/api/connectors/${id}`, { method: 'DELETE' }),
    onSettled: () => refresh(client),
  })
}

export function useChangeSecret() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { id: string; values: Record<string, string> }) =>
      api<{ ok: boolean; error: { category: string; message: string } | null }>(`/api/connectors/${input.id}`, { method: 'PATCH', body: { values: input.values }, timeoutMs: 120_000 }),
    onSettled: () => refresh(client),
  })
}

export function useSaveDomains() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { id: string; domains: string[] }) =>
      api<{ ok: boolean; domains: string[] }>(`/api/connectors/${input.id}`, { method: 'PATCH', body: { domains: input.domains } }),
    onSettled: () => refresh(client),
  })
}
export function useToggleConnector() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { id: string; enabled: boolean }) =>
      api<{ connector: ConnectorView }>(`/api/connectors/${input.id}`, { method: 'PATCH', body: { enabled: input.enabled } }),
    onSettled: () => refresh(client),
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
    onSettled: () => refresh(client),
  })
}

export interface ConnectRow {
  key: string
  name: string
  summary: string
  status: 'linked' | 'installed' | 'available' | 'error' | 'off'
}

export type NotifyPlatform = 'feishu' | 'wecom' | 'dingtalk'

export interface ConnectHomeView {
  wechat: WechatLinkView | null
  webhooks: Partial<Record<NotifyPlatform, string>>
  platforms: ConnectRow[]
}

export interface ConnectTool {
  name: string
  title?: string
  description: string
  descriptionZh: string
  write: boolean
}

export interface ConnectDetailView {
  key: string
  kind: string
  name: string
  summary: string
  status: ConnectRow['status']
  description: { original: string; zh: string; translated: boolean }
  body?: string
  tools: ConnectTool[]
  writes: number
  sourceUrl: string
  version: string | null
  license: string
  runtime: string
  permission: string
  notify: { platform: NotifyPlatform; url: string } | null
  fields?: CatalogField[]
  subtitle?: string
  publisher?: string
  unsupported?: string | null
  connector: null | {
    id: string
    enabled: boolean
    status: ConnectorView['status']
    error: ConnectorView['error']
    hint: string
    domains: string[]
    catalogId: string | null
    source: string
    version: string | null
  }
}

export function useConnectHome() {
  return useQuery({ queryKey: ['connect'], queryFn: () => api<ConnectHomeView>('/api/connect/') })
}

export function useConnectDetail(path: string) {
  return useQuery({ queryKey: ['connect', path], queryFn: () => api<ConnectDetailView>(`/api/connect/${path}`) })
}

export interface MarketEntry {
  source: string
  ref: string
  title: string
  subtitle: string
  summary: string
  publisher: string
  version: string | null
  license: string
}

export function useMarketPage(query: string, source: string) {
  return useInfiniteQuery({
    queryKey: ['connect-market', query, source],
    initialPageParam: '',
    queryFn: ({ pageParam }) =>
      api<{ items: MarketEntry[]; nextCursor: string | null; syncing: boolean }>(
        `/api/connect/market?q=${encodeURIComponent(query)}${source ? `&source=${encodeURIComponent(source)}` : ''}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`,
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  })
}

export function useProbe(source: string, ref: string) {
  return useMutation({
    mutationFn: (fields: Record<string, string>) =>
      api<{ previewId: string; tools: ConnectTool[]; writes: number; domains: string[]; oauth: boolean }>('/api/connect/market/probe', {
        method: 'POST',
        body: { source, ref, fields },
        timeoutMs: 180_000,
      }),
  })
}

export function useSaveWebhook() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { platform: NotifyPlatform; url: string }) =>
      api<{ webhooks: Partial<Record<NotifyPlatform, string>> }>('/api/connect/webhook', { method: 'PUT', body: input }),
    onSettled: () => void client.invalidateQueries({ queryKey: ['connect'] }),
  })
}
