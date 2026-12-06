import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api } from '@/lib/api'

export interface PageSummary {
  id: string
  title: string
  taskId: string | null
  version: number
  versionCount: number
  shareToken: string | null
  createdAt: number
  updatedAt: number
}

export interface PageCapabilities {
  storage: boolean
  model: boolean
  network: boolean
  networkOrigins: string[]
}

export interface PageDetail extends Omit<PageSummary, 'versionCount'> {
  versions: { version: number; createdAt: number; bytes: number }[]
  author: string
  capabilities: PageCapabilities
}

export interface Grant {
  capability: 'storage:shared' | 'model' | 'network'
  detail: { origins?: string[] }
  grantedAt: number
}

export const pageKeys = {
  list: ['pages'] as const,
  one: (id: string) => ['pages', id] as const,
  share: (token: string) => ['pages', 'share', token] as const,
}

export function usePages() {
  return useQuery({
    queryKey: pageKeys.list,
    queryFn: async () => (await api<{ pages: PageSummary[] }>('/api/pages')).pages,
    retry: false,
  })
}

export function useSharedPages() {
  return useQuery({
    queryKey: [...pageKeys.list, 'shared'],
    queryFn: async () => (await api<{ pages: (PageSummary & { author: string })[] }>('/api/pages/shared')).pages,
    retry: false,
  })
}

export function usePage(id: string | undefined) {
  return useQuery({
    queryKey: pageKeys.one(id ?? ''),
    queryFn: async () => (await api<{ page: PageDetail }>(`/api/pages/${encodeURIComponent(id ?? '')}`)).page,
    enabled: !!id,
    retry: false,
  })
}

export function usePageActions(id?: string) {
  const client = useQueryClient()
  const refresh = async (): Promise<void> => {
    await client.invalidateQueries({ queryKey: pageKeys.list })
    if (id) await client.invalidateQueries({ queryKey: pageKeys.one(id) })
  }
  const rename = useMutation({
    mutationFn: (title: string) => api(`/api/pages/${encodeURIComponent(id ?? '')}`, { method: 'PATCH', body: { title } }),
    onSuccess: () => void refresh(),
  })
  const remove = useMutation({
    mutationFn: () => api(`/api/pages/${encodeURIComponent(id ?? '')}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: pageKeys.list })
    },
  })
  const restore = useMutation({
    mutationFn: (version: number) => api(`/api/pages/${encodeURIComponent(id ?? '')}/restore`, { method: 'POST', body: { version } }),
    onSuccess: () => void refresh(),
  })
  const share = useMutation({
    mutationFn: async () => (await api<{ token: string }>(`/api/pages/${encodeURIComponent(id ?? '')}/share`, { method: 'POST', body: {} })).token,
    onSuccess: () => void refresh(),
  })
  const revoke = useMutation({
    mutationFn: (token: string) => api(`/api/pages/${encodeURIComponent(id ?? '')}/share/${encodeURIComponent(token)}`, { method: 'DELETE' }),
    onSuccess: () => void refresh(),
  })
  const preview = useMutation({
    mutationFn: async (file: string) =>
      (await api<{ url: string }>(`/api/pages/${encodeURIComponent(id ?? '')}/preview`, { method: 'POST', body: { file } })).url,
  })
  return { rename, remove, restore, share, revoke, preview }
}

export interface SharedPage {
  page: { id: string; title: string; version: number; author: string; capabilities: PageCapabilities }
  url: string
  expiresAt: string
}

/** Public share metadata; a closed share answers 410 with `closed: true`. */
export function useSharedPage(token: string | undefined) {
  return useQuery({
    queryKey: pageKeys.share(token ?? ''),
    queryFn: async () => {
      const response = await fetch(`/api/pages/share/${encodeURIComponent(token ?? '')}`)
      const body = (await response.json().catch(() => ({}))) as Partial<SharedPage> & { closed?: boolean }
      return { closed: response.status === 410 || body.closed === true, data: body as SharedPage }
    },
    enabled: !!token,
    retry: false,
    staleTime: 60_000,
  })
}

// The link follows the entry the share was created from: LAN stays LAN, the
// public host stays public; the token is the same either way.
export const shareLink = (token: string, origin = window.location.origin): string => `${origin}/v/${token}`

export function useGrants(pageId: string | undefined, token?: string) {
  return useQuery({
    queryKey: ['pages', 'grants', pageId ?? '', token ?? ''],
    queryFn: async () => (await api<{ grants: Grant[] }>(`/api/pages/${encodeURIComponent(pageId ?? '')}/grants`)).grants,
    enabled: !!pageId,
    retry: false,
  })
}

const capabilityPath = (capability: string): string => capability.replace(':', '-')

export function useGrantActions(pageId?: string) {
  const client = useQueryClient()
  const refresh = () => client.invalidateQueries({ queryKey: ['pages', 'grants', pageId ?? ''] })
  const grant = useMutation({
    mutationFn: (capability: string) => api(`/api/pages/${encodeURIComponent(pageId ?? '')}/grants/${capabilityPath(capability)}`, { method: 'POST', body: {} }),
    onSuccess: () => void refresh(),
  })
  const revoke = useMutation({
    mutationFn: (capability: string) => api(`/api/pages/${encodeURIComponent(pageId ?? '')}/grants/${capabilityPath(capability)}`, { method: 'DELETE' }),
    onSuccess: () => void refresh(),
  })
  return { grant, revoke }
}

export function formatDate(at: number): string {
  return new Date(at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}
