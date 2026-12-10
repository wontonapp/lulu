import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api, ApiError } from '@/lib/api'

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
  db: boolean
  user: boolean
  userScopes: ('profile' | 'email')[]
  sample: boolean
  artifact: boolean
  artifactPublish: boolean
  assets: boolean
  assetsUpload: 'interact' | 'admin'
  downloads: boolean
  permissions: boolean
  comments: boolean
  network: boolean
  networkOrigins: string[]
}

export interface PageViewer {
  id: string
  level: 'view' | 'interact' | 'admin' | 'owner'
  isOwner: boolean
  canEdit: boolean
}

export interface PageDetail extends Omit<PageSummary, 'versionCount'> {
  /** The page had a share link at least once; opening the dialog must not mint one. */
  hadShare: boolean
  versions: { version: number; createdAt: number; bytes: number }[]
  /** Event seq of the owning task at fetch time; the panel streams from here. */
  taskSeq: number
  author: string
  capabilities: PageCapabilities
  viewer: PageViewer
  grants: Grant[]
}

export interface Grant {
  capability: 'sample' | 'network'
  detail: { origins?: string[] }
  grantedAt: number
}

export interface DiffFile {
  path: string
  status: 'added' | 'removed' | 'changed' | 'binary'
  lines?: { type: ' ' | '-' | '+'; text: string }[]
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
    onSuccess: () => refresh(),
  })
  const revoke = useMutation({
    mutationFn: (token: string) => api(`/api/pages/${encodeURIComponent(id ?? '')}/share/${encodeURIComponent(token)}`, { method: 'DELETE' }),
    onSuccess: async (_, token) => {
      await client.invalidateQueries({ queryKey: pageKeys.share(token) })
      await refresh()
    },
  })
  const preview = useMutation({
    mutationFn: async ({ file, version }: { file: string; version?: number }) =>
      (await api<{ url: string }>(`/api/pages/${encodeURIComponent(id ?? '')}/preview`, { method: 'POST', body: { file, ...(version === undefined ? {} : { version }) } })).url,
  })
  return { rename, remove, restore, share, revoke, preview }
}

export function usePageDiff(id: string | undefined, from: number | null, to: number | null) {
  return useQuery({
    queryKey: ['pages', 'diff', id ?? '', from ?? 0, to ?? 0],
    queryFn: async () => api<{ from: number; to: number; files: DiffFile[] }>(`/api/pages/${encodeURIComponent(id ?? '')}/diff`, { query: { from: String(from), to: String(to) } }),
    enabled: !!id && from !== null && to !== null && from !== to,
    retry: false,
  })
}

export interface SharedPage {
  page: { id: string; title: string; version: number; author: string; capabilities: PageCapabilities; viewer: PageViewer }
  url: string
  expiresAt: string
}

/** Share metadata; a closed share answers 410 with `closed: true`. */
export function useSharedPage(token: string | undefined) {
  return useQuery({
    queryKey: pageKeys.share(token ?? ''),
    queryFn: async () => {
      const response = await fetch(`/api/pages/share/${encodeURIComponent(token ?? '')}`)
      const body = (await response.json().catch(() => ({}))) as Partial<SharedPage> & { closed?: boolean; error?: { code?: string; message?: string } }
      if (!response.ok && response.status !== 410) throw new ApiError(body.error?.code ?? 'unavailable', response.status, body.error?.message ?? '分享打不开')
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

export function useGrants(pageId: string | undefined) {
  return useQuery({
    queryKey: ['pages', 'grants', pageId ?? ''],
    queryFn: async () => (await api<{ grants: Grant[] }>(`/api/pages/${encodeURIComponent(pageId ?? '')}/grants`)).grants,
    enabled: !!pageId,
    retry: false,
  })
}

export function useGrantActions(pageId?: string) {
  const client = useQueryClient()
  const refresh = () => client.invalidateQueries({ queryKey: ['pages', 'grants', pageId ?? ''] })
  const grant = useMutation({
    mutationFn: (capability: string) => api(`/api/pages/${encodeURIComponent(pageId ?? '')}/grants/${capability}`, { method: 'POST', body: {} }),
    onSuccess: () => void refresh(),
  })
  const revoke = useMutation({
    mutationFn: (capability: string) => api(`/api/pages/${encodeURIComponent(pageId ?? '')}/grants/${capability}`, { method: 'DELETE' }),
    onSuccess: () => void refresh(),
  })
  return { grant, revoke }
}

export function formatDate(at: number): string {
  return new Date(at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}
