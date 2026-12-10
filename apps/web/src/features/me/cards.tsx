import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'

import { AppWindow, Blocks, BookOpen, FolderOpen, Folders, Globe, Paw, Scale, Scroll, Settings, Shield, Users, type IconComponent } from '@/components/icons-core'
import { useMe } from '@/features/auth/session'
import { api, ApiError } from '@/lib/api'
import { usePinnedId } from '@/lib/pinned-card'
import { useCacheVerified } from '@/lib/query-cache'
import { cn } from '@/lib/utils'

/** One entry of the card page; built-in pages and plugin apps are the same thing to the grid and the tab bar. */
export interface Card {
  id: string
  label: string
  /** A picture address for apps that bring their own. */
  icon: IconComponent | string
  to: string
  /** Not a page of this router: opened with a full page load. */
  external?: boolean
  /** The app is installed but did not come up. */
  down?: boolean
}

/** The lulu card has its own face on the page; in the tab bar it is this Kubai icon, so it never repeats the lulu picture of the 对话 slot. */
export const LULU_CARD_ID = 'lulu'

const BUILT_IN: (Card & { admin?: boolean })[] = [
  { id: LULU_CARD_ID, label: '噜噜', icon: Paw, to: '/lulu' },
  { id: 'files', label: '文件', icon: FolderOpen, to: '/files' },
  { id: 'pages', label: '我的网页', icon: Globe, to: '/pages' },
  { id: 'projects', label: '项目', icon: Folders, to: '/projects' },
  { id: 'bounties', label: '悬赏', icon: Scroll, to: '/bounties' },
  { id: 'cobuild', label: '噜噜共建', icon: Blocks, to: '/cobuild' },
  { id: 'help', label: '帮助', icon: BookOpen, to: '/help' },
  { id: 'settings', label: '设置', icon: Settings, to: '/settings' },
  { id: 'admin', label: '管理后台', icon: Shield, to: '/admin', admin: true },
  { id: 'admin-pets', label: '噜噜管理', icon: Paw, to: '/admin/pets', admin: true },
  { id: 'admin-cobuilds', label: '开共建', icon: Users, to: '/admin/cobuilds', admin: true },
  { id: 'admin-bounties', label: '悬赏介入', icon: Scale, to: '/admin/bounties', admin: true },
]

/** What `GET /api/apps` lists for this account. `status` is absent or `ready` for an app that is up. */
interface WireApp {
  id: string
  name: string
  icon?: string | null
  url?: string | null
  status?: string
}

const appsKey = ['apps'] as const

/**
 * A server without the plugin route answers 404; that is "no apps", not a
 * failure. Anything else is a real error and the page says so.
 */
export function useApps(enabled = true) {
  const verified = useCacheVerified()
  return useQuery({
    enabled: enabled && verified,
    queryKey: appsKey,
    queryFn: async (): Promise<WireApp[]> => {
      try {
        const body = await api<{ apps?: WireApp[] }>('/api/apps')
        return Array.isArray(body.apps) ? body.apps : []
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return []
        throw error
      }
    },
    retry: false,
    staleTime: 60_000,
  })
}

/** A path on this origin or a full web address; anything else (`//host`, `javascript:`) is not an address. */
const ADDRESS = /^(\/(?![/\\])|https?:\/\/)/

function appCard(app: WireApp): Card {
  const picture = app.icon && ADDRESS.test(app.icon) ? app.icon : null
  const url = app.url && ADDRESS.test(app.url) ? app.url : null
  // An app's own address is served by the app, not by this router: even on
  // this origin it needs a full page load. Without one, the shell page says so.
  const external = url !== null
  return {
    id: `app:${app.id}`,
    label: app.name,
    icon: picture ?? AppWindow,
    to: url ?? `/app/${encodeURIComponent(app.id)}`,
    ...(external ? { external } : {}),
    ...(app.status && app.status !== 'ready' ? { down: true } : {}),
  }
}

export function useCards(withApps = true): { cards: Card[]; appsFailed: boolean; retryApps: () => void } {
  const admin = useMe().data?.role === 'admin'
  const apps = useApps(withApps)
  const cards = useMemo(
    () => [
      ...BUILT_IN.filter((card) => admin || !card.admin).map(({ admin: _admin, ...card }): Card => card),
      ...(apps.data ?? []).map(appCard),
    ],
    [admin, apps.data],
  )
  return { cards, appsFailed: apps.isError, retryApps: () => void apps.refetch() }
}

/** The pinned card, once it is known to exist for this account. */
export function usePinnedCard(): Card | null {
  const id = usePinnedId()
  // The bar is on every tab page; it asks for the apps only when one is pinned.
  const { cards } = useCards(id?.startsWith('app:') ?? false)
  return (id && cards.find((card) => card.id === id)) || null
}

export function CardIcon({ card, className }: { card: Card; className?: string }) {
  if (typeof card.icon === 'string') return <img src={card.icon} alt="" className={cn('rounded-lg object-cover', className)} />
  const Icon = card.icon
  return <Icon className={className} />
}
