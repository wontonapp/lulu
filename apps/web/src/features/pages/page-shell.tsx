import { Ban, ShieldCheck, ShieldQuestionMark } from '@/components/icons'
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { SandboxFrame } from '@/features/pages/page-frame'
import { useGrantActions, useGrants, type Grant, type PageCapabilities } from '@/features/pages/data'
import { bridgeUrl, createPageBridge, newNonce, type BridgeCapability } from '@/features/pages/bridge'
import { api, ApiError } from '@/lib/api'
import { previewSrc, usePreviewOrigin } from '@/lib/preview'

const CAPABILITY_LABEL: Record<string, string> = {
  'storage:shared': '写共用数据',
  model: '用你的额度问模型',
  network: '连外部网站',
}

const GRANT_PROMPT: Record<BridgeCapability, { title: string; body: string }> = {
  'storage:shared': {
    title: '让这个网页写共用数据？',
    body: '打开这个网页的人会看到同一份数据，每个人也还有自己的一份。',
  },
  model: {
    title: '让这个网页问模型？',
    body: '用你自己的额度，每个网页每小时最多 30 次。',
  },
  network: {
    title: '让这个网页连外部网站？',
    body: '只连它声明的地址，其它照样进不来。',
  },
}

export function PageShell({
  pageId,
  url,
  title,
  capabilities,
  frameRef,
  picking,
  onLoad,
  onUrlStale,
  toolbar,
  bare,
  permissionsOpen,
  onPermissionsOpenChange,
 
}: {
  pageId: string
  url: string
  title: string
  capabilities: PageCapabilities
  frameRef?: RefObject<HTMLIFrameElement | null>
  picking?: boolean
  onLoad?: () => void
  /** The signed URL carries the network origins, so it must be reminted after a grant change. */
  onUrlStale: () => void
  /** Toolbar children render before the permission button. */
  toolbar?: ReactNode
  /** The caller draws the toolbar row above (a single mobile header). */
  bare?: boolean
  permissionsOpen?: boolean
  onPermissionsOpenChange?: (open: boolean) => void
}) {
  const localRef = useRef<HTMLIFrameElement>(null)
  const ref = frameRef ?? localRef
  const grants = useGrants(pageId)
  const actions = useGrantActions(pageId)
  const [localPanel, setLocalPanel] = useState(false)
  const panel = permissionsOpen ?? localPanel
  const setPanel = onPermissionsOpenChange ?? setLocalPanel
  const [asked, setAsked] = useState<BridgeCapability | null>(null)
  const [shown, setShown] = useState<BridgeCapability>('model')
  const [denied, setDenied] = useState(false)
  const asker = useRef<((allowed: boolean) => void) | null>(null)
  const nonce = useMemo(() => newNonce(), [url])
  const origin = usePreviewOrigin()
  const frameUrl = useMemo(() => bridgeUrl(previewSrc(url, origin), nonce), [url, nonce, origin])
  const networkGranted = grants.data?.some((item) => item.capability === 'network') ?? false
  const networkOrigins = capabilities.networkOrigins

  useEffect(() => {
    const frame = ref.current
    if (!frame) return
    return createPageBridge({
      window,
      iframe: frame,
      nonce,
      declared: { storage: capabilities.storage, model: capabilities.model, network: capabilities.network },
      api: {
        kv: {
          get: async (scope, key) => {
            try {
              return (await api<{ value: unknown }>(`/api/pages/${pageId}/kv/${scope}/${key}`)).value
            } catch (error) {
              if (error instanceof ApiError && error.code === 'not_found') return null
              throw error
            }
          },
          set: async (scope, key, value) => {
            await api(`/api/pages/${pageId}/kv/${scope}/${key}`, { method: 'PUT', body: { value } })
          },
          delete: async (scope, key) => {
            await api(`/api/pages/${pageId}/kv/${scope}/${key}`, { method: 'DELETE' })
          },
          list: async (scope, prefix) => {
            const query = prefix ? `?prefix=${encodeURIComponent(prefix)}` : ''
            return (await api<{ entries: { key: string; value: unknown }[] }>(`/api/pages/${pageId}/kv/${scope}${query}`)).entries
          },
        },
        hasGrant: (capability) => grants.data?.some((item) => item.capability === capability) ?? false,
        model: async (input, system) =>
          (await api<{ text: string }>(`/api/pages/${pageId}/model`, { method: 'POST', body: { input, system } })).text,
        askGrant: (capability) => {
          setShown(capability)
          setAsked(capability)
          return new Promise<boolean>((resolve) => {
            asker.current = resolve
          })
        },
      },
    })
  }, [pageId, nonce, ref, capabilities.storage, capabilities.model, capabilities.network])

  const decide = async (allowed: boolean, explicit?: BridgeCapability): Promise<void> => {
    const capability = explicit ?? asked
    const settle = asker.current
    asker.current = null
    setAsked(null)
    if (!capability) return
    if (!allowed) {
      settle?.(false)
      return
    }
    try {
      await actions.grant.mutateAsync(capability)
    } catch {
      // The retry in the bridge surfaces the API reason to the page.
      settle?.(false)
      return
    }
    settle?.(true)
    if (capability === 'network') onUrlStale()
  }

  const revoke = async (grant: Grant): Promise<void> => {
    await actions.revoke.mutateAsync(grant.capability)
    if (grant.capability === 'network') onUrlStale()
  }

  const showNetwork = capabilities.network && networkOrigins.length > 0 && !networkGranted && !denied

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {!bare && (
        <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-1 border-b bg-card px-2 py-1">
          {toolbar}
          <span className="min-w-0 flex-1" />
          <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs" onClick={() => setPanel(true)} aria-label="网页权限">
            <ShieldQuestionMark className="size-3.5" /> 权限
          </Button>
        </div>
      )}
      {showNetwork && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-info/8 px-3 py-1.5 text-[11px] text-info">
          <span className="min-w-0 flex-1">这个网页会连接 {networkOrigins.map((item) => new URL(item).host).join('、')}</span>
          <Button size="sm" className="h-6 px-2 text-[11px]" onClick={() => void decide(true, 'network')} disabled={actions.grant.isPending}>
            允许
          </Button>
          <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px]" onClick={() => setDenied(true)}>
            不允许
          </Button>
        </div>
      )}
      <SandboxFrame url={frameUrl} title={title} frameRef={ref} picking={picking} onLoad={onLoad} className="min-h-0 flex-1" />

      <Dialog open={asked !== null} onOpenChange={(open) => !open && void decide(false)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{GRANT_PROMPT[shown].title}</DialogTitle>
            <DialogDescription>{GRANT_PROMPT[shown].body}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => void decide(false)}>
              不允许
            </Button>
            <Button onClick={() => void decide(true)} disabled={actions.grant.isPending}>
              允许
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={panel} onOpenChange={setPanel}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>这个网页拿到的权限</DialogTitle>
            <DialogDescription>撤销后，网页下次再用这项能力会重新问。</DialogDescription>
          </DialogHeader>
          {grants.data && grants.data.length > 0 ? (
            <div className="divide-y rounded-lg border text-sm">
              {grants.data.map((grant) => (
                <div key={grant.capability} className="flex items-center gap-2 p-2.5">
                  <ShieldCheck className="size-4 text-ok" />
                  <span className="flex-1">{CAPABILITY_LABEL[grant.capability]}</span>
                  <Button size="sm" variant="ghost" onClick={() => void revoke(grant)} disabled={actions.revoke.isPending}>
                    撤销
                  </Button>
                </div>
              ))}
            </div>
          ) : (
            <div className="flex items-center gap-2 rounded-lg border p-3 text-sm text-muted-foreground">
              <Ban className="size-4" /> 还没给过权限
            </div>
          )}
          {capabilities.network && networkOrigins.length > 0 && !networkGranted && (
            <div className="rounded-lg border p-3 text-xs text-muted-foreground">
              联网还没允许：{networkOrigins.map((item) => new URL(item).host).join('、')}
              <Button size="sm" className="ml-2 h-6 px-2 text-xs" onClick={() => void decide(true, 'network')}>
                允许
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
