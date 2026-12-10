import { useQuery } from '@tanstack/react-query'
import { Crosshair, ExternalLink, Globe, MoreHorizontal, RotateCw, ShieldQuestionMark } from '@/components/icons'
import { useEffect, useRef, useState } from 'react'

import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { usePickBridge } from '@/features/pages/page-frame'
import { useMe } from '@/features/auth/session'
import { PageShell } from '@/features/pages/page-shell'
import { usePage } from '@/features/pages/data'
import { useIsMobile } from '@/hooks/use-media'
import { PageLoading } from '@/components/step-eyes'
import { api } from '@/lib/api'
import { directPreview } from '@/lib/direct'
import type { PreviewPick } from '@/lib/pick'
import { previewSrc, usePreviewHealth, usePreviewOrigin } from '@/lib/preview'
import type { TaskView } from '@/lib/task-view'
import { cn } from '@/lib/utils'

/** Signed preview links last an hour (PREVIEW_TTL_SECONDS); older tasks need a fresh one. */
export function useLivePreviewUrl(taskId: string | null, preview: NonNullable<TaskView['preview']>, origin: string | undefined) {
  const expired = preview.expiresAt > 0 && preview.expiresAt < Date.now() + 30_000
  const fresh = useQuery({
    queryKey: ['preview', preview.pageId ?? taskId, preview.path],
    queryFn: () =>
      api<{ url: string; expiresAt: number }>(
        preview.pageId ? `/api/pages/${encodeURIComponent(preview.pageId)}/preview` : `/api/tasks/${encodeURIComponent(taskId ?? '')}/preview`,
        {
          method: 'POST',
          body: { file: preview.path, ...(origin ? { origin } : {}) },
        },
      ),
    enabled: expired && !!(preview.pageId ?? taskId),
    staleTime: 30 * 60_000,
    retry: false,
  })
  const url = expired ? fresh.data?.url : preview.url
  const swapped = url ? directPreview(previewSrc(url, origin)) : url
  return { expired, fresh, url: swapped }
}

function LivePreview({ taskId, preview, onPick }: { taskId: string | null; preview: NonNullable<TaskView['preview']>; onPick?: (pick: PreviewPick) => void }) {
  const [nonce, setNonce] = useState(0)
  const [reminted, setReminted] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [slow, setSlow] = useState(false)
  const [permissions, setPermissions] = useState(false)
  const mobile = useIsMobile()
  const frameRef = useRef<HTMLIFrameElement>(null)
  const origin = usePreviewOrigin()
  const live = useLivePreviewUrl(taskId, preview, origin)
  const url = reminted ?? live.url
  const expired = live.expired && reminted === null
  const fresh = live.fresh
  const pick = usePickBridge(frameRef, url ?? '', preview.pageId, onPick)
  const health = usePreviewHealth(origin, url)
  const page = usePage(preview.pageId)
  const me = useMe()
  const capabilities = page.data?.capabilities ?? { db: false, user: true, userScopes: [], sample: false, artifact: false, artifactPublish: false, assets: false, assetsUpload: 'admin', downloads: false, permissions: false, comments: false, network: false, networkOrigins: [] }
  const remint = async (): Promise<void> => {
    if (!preview.pageId) return
    const next = await api<{ url: string }>(`/api/pages/${encodeURIComponent(preview.pageId ?? '')}/preview`, { method: 'POST', body: { file: preview.path, ...(origin ? { origin } : {}) } })
    setReminted(next.url)
  }

  // A frame blocked by CSP or a dead gate still fires no useful event; the
  // health probe catches the gate, the timer catches everything else.
  useEffect(() => {
    setLoaded(false)
    setSlow(false)
    if (!url) return
    const timer = setTimeout(() => setSlow(true), 8_000)
    return () => clearTimeout(timer)
  }, [url, nonce])
  const broken = health.data?.ok === false || health.isError || (slow && !loaded)
  const retry = (): void => {
    setNonce((value) => value + 1)
    void health.refetch()
  }

  if (expired && fresh.isError) return <ErrorState error={fresh.error} onRetry={() => void fresh.refetch()} />
  if (!origin || (!url) ) {
    return (
      <div className="flex h-full flex-col">
        <PageLoading />
      </div>
    )
  }

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      {mobile ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="absolute top-2 right-2 z-10 size-8 border bg-card/90 shadow-sm backdrop-blur" aria-label="预览操作">
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <p className="truncate px-2 py-1.5 font-mono text-[11px] text-muted-foreground">{url ?? preview.path}</p>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => setNonce((n) => n + 1)} disabled={!url}><RotateCw /> 刷新</DropdownMenuItem>
            <DropdownMenuItem onSelect={pick.toggle} disabled={!url || pick.support === 'no'}><Crosshair /> {pick.picking ? '退出点选' : '点选内容'}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setPermissions(true)}><ShieldQuestionMark /> 网页权限</DropdownMenuItem>
            {url && (
              <DropdownMenuItem asChild>
                <a href={url} target="_blank" rel="noreferrer"><ExternalLink /> 新窗口打开</a>
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <div className="flex h-9 shrink-0 items-center gap-1 border-b bg-card px-2">
        <Button variant="ghost" size="icon" className="size-7" onClick={() => setNonce((n) => n + 1)} aria-label="刷新" disabled={!url}>
          <RotateCw />
        </Button>
        <span className="min-w-0 flex-1 truncate rounded-md bg-muted px-2.5 py-1 font-mono text-[11px] text-muted-foreground">{url ?? preview.path}</span>
        <Button
          variant={pick.picking ? 'default' : 'ghost'}
          size="icon"
          className={cn('size-7', pick.support === 'no' && 'text-muted-foreground/50')}
          onClick={pick.toggle}
          aria-label={pick.picking ? '退出点选' : '点选内容'}
          aria-pressed={pick.picking}
          disabled={!url || pick.support === 'no'}
        >
          <Crosshair />
        </Button>
        <Button variant="ghost" size="icon" className="size-7" onClick={() => setPermissions(true)} aria-label="网页权限">
          <ShieldQuestionMark />
        </Button>
        {url && (
          <Button variant="ghost" size="icon" className="size-7" asChild>
            <a href={url} target="_blank" rel="noreferrer" aria-label="新窗口打开">
              <ExternalLink />
            </a>
          </Button>
        )}
        </div>
      )}
      {(pick.picking || pick.note) && (
        <div className={cn('shrink-0 border-b px-3 py-1 text-[11px]', pick.picking ? 'bg-info/8 text-info' : 'bg-warn/10 text-warn')}>
          {pick.picking ? '点一下页面里想改的地方，再点一次按钮退出' : pick.note}
        </div>
      )}
      {!url ? (
        <Skeleton className="m-3 flex-1" />
      ) : broken ? (
        <ErrorState
          copy={{
            code: 'preview_down',
            title: '这个网页暂时打不开',
            hint: '预览还没准备好，过一会儿再试。',
            detail: health.error ? String((health.error as Error).message) : `预览服务返回 ${health.data?.status ?? 0}（${origin}）`,
          }}
          onRetry={retry}
        />
      ) : preview.pageId ? (
        page.data ? <PageShell
          key={nonce}
          pageId={preview.pageId}
          version={page.data.version}
          url={url}
          title="网页预览"
          capabilities={capabilities}
          viewer={page.data.viewer}
          me={{ id: me.data?.id ?? '', name: me.data?.displayName || me.data?.username || '' }}
          onArtifact={() => void page.refetch()}
          frameRef={frameRef}
          picking={pick.picking}
          permissionsOpen={permissions}
          onPermissionsOpenChange={setPermissions}
          onLoad={() => {
            setLoaded(true)
            pick.probe()
          }}
          onUrlStale={() => void remint()}
        /> : <Skeleton className="m-3 flex-1" />) : (
        <PageShell
          pageId=""
          version={1}
          url={url}
          title="网页预览"
          capabilities={{ db: false, user: true, userScopes: [], sample: false, artifact: false, artifactPublish: false, assets: false, assetsUpload: 'admin', downloads: false, permissions: false, comments: false, network: false, networkOrigins: [] }}
          viewer={{ id: me.data?.id ?? '', level: 'owner', isOwner: true, canEdit: true }}
          me={{ id: me.data?.id ?? '', name: me.data?.displayName || me.data?.username || '' }}
          frameRef={frameRef}
          picking={pick.picking}
          permissionsOpen={permissions}
          onPermissionsOpenChange={setPermissions}
          onLoad={() => {
            setLoaded(true)
            pick.probe()
          }}
          onUrlStale={() => void remint()}
        />
      )}
    </div>
  )
}

export function PreviewView({ taskId, view, onPick }: { taskId: string | null; view: TaskView; onPick?: (pick: PreviewPick) => void }) {
  const preview = view.preview
  if (!preview) {
    return (
      <Empty className="h-full">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Globe />
          </EmptyMedia>
          <EmptyTitle>还没有预览</EmptyTitle>
        </EmptyHeader>
      </Empty>
    )
  }
  return <LivePreview taskId={taskId} preview={preview} onPick={onPick} />
}
