import { Ban, ShieldCheck } from '@/components/icons'
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { SandboxFrame } from '@/features/pages/page-frame'
import { useGrantActions, useGrants, type Grant, type PageCapabilities, type PageViewer } from '@/features/pages/data'
import { bridgeUrl, createPageBridge, newNonce, type GrantCapability } from '@/features/pages/bridge'
import { api, ApiError } from '@/lib/api'
import { previewSrc, usePreviewOrigin } from '@/lib/preview'

const CAPABILITY_LABEL: Record<string, string> = {
  sample: '调用噜噜',
  network: '连外部网站',
}

const GRANT_PROMPT: Record<GrantCapability, { title: string; body: string }> = {
  sample: { title: '让这个网页用噜噜', body: '会花查看的人自己的点数。' },
  network: { title: '让这个网页连外部网站', body: '只连它声明的网站。' },
}

interface DownloadAsk {
  filename: string
  size: number
  resolve: (allowed: boolean) => void
}

export function PageShell({
  pageId,
  version,
  url,
  title,
  capabilities,
  viewer,
  me,
  readOnly,
  frameRef,
  picking,
  onLoad,
  onArtifact,
  onUrlStale,
  permissionsOpen,
  onPermissionsOpenChange,
}: {
  pageId: string
  version: number
  url: string
  title: string
  capabilities: PageCapabilities
  viewer: PageViewer
  me: { id: string; name: string }
  readOnly?: boolean
  frameRef?: RefObject<HTMLIFrameElement | null>
  picking?: boolean
  onLoad?: () => void
  onArtifact?: () => void
  /** The signed URL carries the network origins, so it must be reminted after a grant change. */
  onUrlStale: () => void
  permissionsOpen?: boolean
  onPermissionsOpenChange?: (open: boolean) => void
}) {
  const localRef = useRef<HTMLIFrameElement>(null)
  const ref = frameRef ?? localRef
  const bridge = useRef<{ key: string; stop: () => void; timer?: ReturnType<typeof setTimeout> } | null>(null)
  const onArtifactRef = useRef(onArtifact)
  onArtifactRef.current = onArtifact
  const capsRef = useRef(capabilities)
  capsRef.current = capabilities
  const viewerRef = useRef(viewer)
  viewerRef.current = viewer
  const meRef = useRef(me)
  meRef.current = me
  const readOnlyRef = useRef(readOnly)
  readOnlyRef.current = readOnly
  const grants = useGrants(pageId)
  const actions = useGrantActions(pageId)
  const [localPanel, setLocalPanel] = useState(false)
  const panel = permissionsOpen ?? localPanel
  const setPanel = onPermissionsOpenChange ?? setLocalPanel
  const [asked, setAsked] = useState<GrantCapability | null>(null)
  const [shown, setShown] = useState<GrantCapability>('sample')
  const [download, setDownload] = useState<DownloadAsk | null>(null)
  const [denied, setDenied] = useState(false)
  const asker = useRef<((allowed: boolean) => void) | null>(null)
  const queuedGrants = useRef<{ capability: GrantCapability; resolve: (allowed: boolean) => void }[]>([])
  const openAsk = useRef(false)
  const manageResolve = useRef<(() => void) | null>(null)
  // Only a network grant changes the signed URL; a new nonce reloads the frame
  // so connect-src follows. A sample grant applies in place.
  const networkKey = (grants.data ?? []).some((grant) => grant.capability === 'network') ? 'network' : ''
  const nonce = useMemo(() => newNonce(), [url, networkKey])
  const origin = usePreviewOrigin()
  const frameUrl = useMemo(() => bridgeUrl(previewSrc(url, origin), nonce, version, pageId), [url, nonce, origin, version, pageId])
  const networkGranted = grants.data?.some((item) => item.capability === 'network') ?? false
  const networkOrigins = capabilities.networkOrigins
  const sampleGranted = grants.data?.some((item) => item.capability === 'sample') ?? false

  const aborts = useRef(new Map<string, AbortController>())
  const grantsRef = useRef(grants.data ?? [])
  grantsRef.current = grants.data ?? []
  const downloadOpen = useRef(false)

  const readNdjson = async (response: Response, onDelta: (text: string, delta: string) => void): Promise<{ text: string; truncated: boolean; modelTierApplied?: string }> => {
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: { code: string; message: string; reason?: string } }
      throw Object.assign(new Error(body.error?.message ?? '模型没回答'), { code: body.error?.code ?? 'upstream_error', reason: body.error?.reason })
    }
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let text = ''
    let done: { text: string; truncated: boolean; modelTierApplied?: string } | null = null
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      buffer += decoder.decode(chunk.value, { stream: true })
      for (;;) {
        const cut = buffer.indexOf('\n')
        if (cut < 0) break
        const line = buffer.slice(0, cut)
        buffer = buffer.slice(cut + 1)
        if (line === '') continue
        const event = JSON.parse(line) as { type: string; delta?: string; text?: string; truncated?: boolean; modelTierApplied?: string; code?: string; message?: string }
        if (event.type === 'text' && event.delta) {
          text += event.delta
          onDelta(text, event.delta)
        } else if (event.type === 'done') {
          done = { text: event.text ?? text, truncated: Boolean(event.truncated), ...(event.modelTierApplied ? { modelTierApplied: event.modelTierApplied } : {}) }
        } else if (event.type === 'error') {
          throw Object.assign(new Error(event.message ?? '模型出错了'), { code: event.code ?? 'upstream_error', reason: (event as { reason?: string }).reason })
        }
      }
    }
    if (!done) throw new Error('模型连接断了')
    return done
  }

  useEffect(() => {
    const frame = ref.current
    if (!frame) return
    const key = `${pageId}|${nonce}`
    const later = (entry: { stop: () => void; timer?: ReturnType<typeof setTimeout> }) => () => {
      // StrictMode tears the effect down and up in the same tick: a deferred
      // stop lets the second pass keep this bridge and its live stream.
      entry.timer = setTimeout(() => {
        if (bridge.current !== entry) return
        entry.stop()
        bridge.current = null
      }, 0)
    }
    if (bridge.current?.key === key) {
      if (bridge.current.timer) clearTimeout(bridge.current.timer)
      bridge.current.timer = undefined
      return later(bridge.current)
    }
    bridge.current?.stop()
    const stop = createPageBridge({
      window,
      iframe: frame,
      nonce,
      pageId,
      pageVersion: version,
      declared: () => capsRef.current,
      viewer: () => viewerRef.current,
      me: () => meRef.current,
      grants: () => grantsRef.current,
      readOnly: () => Boolean(readOnlyRef.current),
      onArtifact: () => onArtifactRef.current?.(),
      api: {
        db: {
          get: async (path) => api(`/api/pages/${pageId}/db/doc`, { query: { path } }),
          set: async (path, data, merge) => {
            await api(`/api/pages/${pageId}/db/doc`, { method: 'PUT', body: { path, data, merge } })
          },
          add: async (path, data) => (await api<{ path: string }>(`/api/pages/${pageId}/db/doc`, { method: 'POST', body: { path, data } })).path,
          remove: async (path) => {
            await api(`/api/pages/${pageId}/db/doc`, { method: 'DELETE', query: { path } })
          },
          query: async (path, spec) => (await api<{ docs: { id: string; data: unknown }[] }>(`/api/pages/${pageId}/db/query`, { query: { path, spec: JSON.stringify(spec) } })).docs,
          acquire: async (path, holder, ttlMs, data) => api(`/api/pages/${pageId}/db/acquire`, { method: 'POST', body: { path, holder, ttlMs, data } }),
        },
        subscribe: async (stream, sub, kind, path, spec) => {
          const response = await fetch(`/api/pages/${pageId}/stream/${encodeURIComponent(stream)}/subscribe`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sub, kind, path, spec }) })
          if (!response.ok) {
            const body = (await response.json().catch(() => ({}))) as { error?: { code: string; message: string; reason?: string } }
            throw body.error ?? { code: 'unavailable', message: '实时订阅失败' }
          }
        },
        unsubscribe: async (stream, sub) => {
          await fetch(`/api/pages/${pageId}/stream/${encodeURIComponent(stream)}/unsubscribe`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sub }) })
        },
        sample: async (id, input, system, format, onDelta) => {
          const controller = new AbortController()
          aborts.current.set(id, controller)
          try {
            const response = await fetch(`/api/pages/${pageId}/sample`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ input, system, format }),
              signal: controller.signal,
            })
            return await readNdjson(response, onDelta)
          } finally {
            aborts.current.delete(id)
          }
        },
        sampleCancel: (id) => aborts.current.get(id)?.abort(),
        sampleLimits: async () => api(`/api/pages/${pageId}/sample/limits`),
        profiles: async (ids) => (await api<{ profiles: Record<string, unknown> }>(`/api/pages/${pageId}/profiles`, { query: { ids: ids.join(',') } })).profiles,
        userSearch: async (q) => (await api<{ profiles: unknown[] }>(`/api/pages/${pageId}/user-search`, { query: { q } })).profiles,
        assetUpload: async (body) => (await api<{ asset: unknown }>(`/api/pages/${pageId}/assets`, { method: 'POST', body, timeoutMs: 10 * 60_000 })).asset,
        assetList: async () => api(`/api/pages/${pageId}/assets`),
        assetRemove: async (ref) => api(`/api/pages/${pageId}/assets/${encodeURIComponent(ref)}`, { method: 'DELETE' }),
        publish: async (html, expected) => {
          const answer = await api<{ version: string }>(`/api/pages/${pageId}/publish`, { method: 'POST', body: { html, version: expected }, timeoutMs: 10 * 60_000 })
          return answer
        },
        saveDownload: (file) => {
          if (downloadOpen.current) throw { code: 'rate_limited', message: '还有一份没决定' }
          downloadOpen.current = true
          let body: string | Uint8Array
          try {
            body = file.b64 !== undefined
              ? Uint8Array.from(atob(file.b64), (char) => char.charCodeAt(0))
              : file.kind === 'json' ? JSON.stringify(file.value, null, 2) : (file.text ?? '')
          } catch (error) {
            downloadOpen.current = false
            throw { code: 'bad_request', message: String((error as Error).message) }
          }
          const blob = new Blob([body as BlobPart], { type: file.type ?? 'application/octet-stream' })
          const ask = Promise.withResolvers<boolean>()
          setDownload({ filename: file.filename, size: blob.size, resolve: ask.resolve })
          return ask.promise.then((allowed) => {
            downloadOpen.current = false
            if (!allowed) throw { code: 'declined', message: '看的人没保存' }
            const href = URL.createObjectURL(blob)
            const anchor = document.createElement('a')
            anchor.href = href
            anchor.download = file.filename
            anchor.rel = 'noopener'
            anchor.style.display = 'none'
            document.body.appendChild(anchor)
            anchor.click()
            anchor.remove()
            setTimeout(() => URL.revokeObjectURL(href), 60_000)
            return { status: file.request ? ('delivered' as const) : ('saved' as const) }
          })
        },
        grant: (capability) => {
          const answer = Promise.withResolvers<boolean>()
          queuedGrants.current.push({ capability, resolve: answer.resolve })
          if (!openAsk.current) {
            const next = queuedGrants.current.shift()
            if (next) {
              openAsk.current = true
              setShown(next.capability)
              setAsked(next.capability)
              asker.current = next.resolve
            }
          }
          return answer.promise
        },
        manage: () => {
          setPanel(true)
          return new Promise<void>((resolve) => {
            manageResolve.current = () => resolve(undefined)
          })
        },
      },
    })
    const entry = { key, stop }
    bridge.current = entry
    return later(entry)
  }, [pageId, version, nonce, ref, capabilities, viewer, me, readOnly])

  const nextAsk = (): void => {
    let next = queuedGrants.current.shift()
    while (next && grantsRef.current.some((grant) => grant.capability === next!.capability)) {
      next.resolve(true)
      next = queuedGrants.current.shift()
    }
    if (!next) {
      openAsk.current = false
      asker.current = null
      setAsked(null)
      return
    }
    setShown(next.capability)
    setAsked(next.capability)
    asker.current = next.resolve
  }

  const decide = async (allowed: boolean, explicit?: GrantCapability): Promise<void> => {
    if (explicit) {
      if (!allowed) return
      try {
        await actions.grant.mutateAsync(explicit)
      } catch {
        return
      }
      if (explicit === 'network') onUrlStale()
      return
    }
    const capability = asked
    const settle = asker.current
    if (!capability || !settle) return
    setAsked(null)
    if (!allowed) {
      settle(false)
      nextAsk()
      return
    }
    try {
      await actions.grant.mutateAsync(capability)
    } catch {
      settle(false)
      nextAsk()
      return
    }
    settle(true)
    if (capability === 'network') onUrlStale()
    nextAsk()
  }

  const revoke = async (grant: Grant): Promise<void> => {
    await actions.revoke.mutateAsync(grant.capability)
    if (grant.capability === 'network') onUrlStale()
  }

  const closePanel = (open: boolean): void => {
    setPanel(open)
    if (!open && manageResolve.current) {
      manageResolve.current()
      manageResolve.current = null
    }
  }

  const answerDownload = (allowed: boolean): void => {
    downloadOpen.current = false
    download?.resolve(allowed)
    setDownload(null)
  }

  const showNetwork = capabilities.network && networkOrigins.length > 0 && !networkGranted && !denied

  return (
    <div className="flex min-h-0 flex-1 flex-col">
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

      <Dialog open={download !== null} onOpenChange={(open) => !open && answerDownload(false)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>保存文件</DialogTitle>
            <DialogDescription>
              {download?.filename} · {download ? Math.max(1, Math.round(download.size / 1024)) : 0} KB
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => answerDownload(false)}>
              取消
            </Button>
            <Button onClick={() => answerDownload(true)}>保存</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={panel} onOpenChange={closePanel}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>这个网页拿到的权限</DialogTitle>
            <DialogDescription>撤销后，网页下次再用会重新申请。</DialogDescription>
          </DialogHeader>
          {(grants.data ?? []).length > 0 ? (
            <div className="divide-y rounded-lg border text-sm">
              {(grants.data ?? []).map((grant) => (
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
          {capabilities.sample && !sampleGranted && (
            <Button size="sm" variant="outline" onClick={() => void decide(true, 'sample')}>
              允许用噜噜
            </Button>
          )}
          {capabilities.network && networkOrigins.length > 0 && !networkGranted && (
            <Button size="sm" variant="outline" onClick={() => void decide(true, 'network')}>
              允许连外部网站
            </Button>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
