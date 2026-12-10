import { ArrowLeft, Check, MoreHorizontal, ExternalLink, History, Share, ShieldQuestionMark, Trash, X } from '@/components/icons'
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ErrorState } from '@/components/error-state'
import { LinkStatus } from '@/components/network-status'
import { Skeleton } from '@/components/ui/skeleton'
import type { PageRef } from '@/features/agents/model'
import { describeError } from '@/lib/errors'
import { useIsMobile } from '@/hooks/use-media'
import { useTaskStream } from '@/hooks/use-task-stream'
import { useOverlayHistory } from '@/lib/overlay-history'
import { previewSrc, usePreviewOrigin } from '@/lib/preview'
import { cn } from '@/lib/utils'


import { useMe } from '@/features/auth/session'
import { usePage, usePageActions } from './data'
import { PageShell } from './page-shell'
import { PageShareDialog } from './page-share-dialog'
import { pageTypeLabel } from './page-card'

/**
 * The page reader: right-hand column in a conversation, the whole detail view
 * of 「我的网页」. The frame is the same sandboxed one the computer panel uses.
 */
export function PagePanel({ pageId, initial, onClose, manage, inline }: { pageId: string; initial?: PageRef; onClose: () => void; manage?: boolean; inline?: boolean }) {
  const mobile = useIsMobile()
  const navigate = useNavigate()
  const overlay = useOverlayHistory(mobile && !inline, onClose)
  const page = usePage(pageId)
  const actions = usePageActions(pageId)
  const origin = usePreviewOrigin()
  const [shareOpen, setShareOpen] = useState(false)
  const [permissionsOpen, setPermissionsOpen] = useState(false)
  const [renameOpen, setRenameOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [url, setUrl] = useState<string | null>(null)
  const [previewError, setPreviewError] = useState<unknown>(null)
  const previewSeq = useRef(0)
  const [viewed, setViewed] = useState<number | null>(null)
  const me = useMe()
  const detail = page.data
  const latest = detail?.version ?? initial?.version ?? 1
  const version = viewed ?? latest
  const versions = detail?.versions ?? [{ version, createdAt: 0 }]
  const kind: PageRef['kind'] = initial?.kind ?? 'page'
  const heading = detail?.title ?? initial?.title ?? ''

  useEffect(() => {
    if (detail) setTitle(detail.title)
  }, [detail])

  // The page follows its task: a new publish changes the detail and the signed
  // URL; without this the reader keeps an old version and an expired grant.
  const stream = useTaskStream(detail?.taskId ?? null, { fold: false, keep: false, from: detail?.taskSeq ?? null, onSync: () => void page.refetch() })
  const seen = useRef(0)
  const seenTask = useRef(detail?.taskId ?? null)
  useEffect(() => {
    if (seenTask.current !== (detail?.taskId ?? null)) {
      seenTask.current = detail?.taskId ?? null
      seen.current = 0
    }
    const events = stream.events
    if (events.length <= seen.current) return
    const fresh = events.slice(seen.current)
    seen.current = events.length
    if (fresh.some((event) => event.kind === 'preview.ready' && event.payload.pageId === pageId)) void page.refetch()
  }, [stream.version, pageId, page.refetch, detail?.taskId])

  const remint = (): void => {
    const seq = ++previewSeq.current
    actions.preview.mutateAsync({ file: 'index.html', ...(viewed === null ? {} : { version: viewed }) }).then(
      (next) => {
        if (seq === previewSeq.current) {
          setUrl(next)
          setPreviewError(null)
        }
      },
      (error) => {
        if (seq !== previewSeq.current) return
        setPreviewError(error)
        fail(error)
      },
    )
  }

  // The signed grant expires; mint one again whenever the shown version changes.
  useEffect(() => {
    setUrl(null)
    setPreviewError(null)
    remint()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageId, version])

  const restore = (): void => {
    if (viewed === null) return
    actions.restore.mutate(viewed, {
      onSuccess: () => {
        toast.success(`已恢复第 ${viewed} 版（存成一个新版本）`)
        setViewed(null)
      },
      onError: fail,
    })
  }

  const download = (): void => {
    window.location.assign(`/api/pages/${encodeURIComponent(pageId)}/download`)
  }

  const fail = (failure: unknown): void => {
    const copy = describeError(failure)
    toast.error(copy.title, { description: copy.hint })
  }

  const remove = (): void => {
    if (!window.confirm(`删除“${heading}”？30 天后清掉。`)) return
    actions.remove.mutate(undefined, {
      onSuccess: () => {
        // The page that showed it is gone: on its own address it is replaced, not left behind.
        const replace = inline || overlay.onTop()
        if (!inline) onClose()
        navigate('/pages', { replace })
      },
    })
  }

  const versionSelect = (
    <Select
      value={String(version)}
      onValueChange={(value) => setViewed(Number(value) === latest ? null : Number(value))}
    >
      <SelectTrigger size="sm" className={cn('shrink-0', mobile && 'h-8 gap-1 px-2')} aria-label="版本">
        {/* The closed control says only which version; "最新" is in the open list. */}
        <SelectValue>第 {version} 版</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {versions.map((one) => (
          <SelectItem key={one.version} value={String(one.version)}>
            第 {one.version} 版{one.version === latest ? ' · 最新' : ''}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )

  return (
    <div {...(mobile && !inline ? { role: 'dialog', 'aria-modal': true, 'aria-label': heading } : {})} className={mobile && !inline ? 'fixed inset-0 z-50 flex flex-col bg-background' : 'flex h-full min-h-0 flex-col bg-background md:border-l'}>
      <header className={cn('flex h-(--bar) shrink-0 items-center gap-1 border-b pt-[env(safe-area-inset-top)]', mobile ? 'pr-2 pl-1' : 'px-2')}>
        <Button
          variant="ghost"
          size="icon"
          className="size-9 shrink-0"
          onClick={overlay.close}
          aria-label={mobile || manage ? '返回' : '收起面板'}
          {...(mobile || manage ? { 'data-back': true } : {})}
        >
          {mobile || manage ? <ArrowLeft /> : <X />}
        </Button>
        {mobile ? (
          <button
            type="button"
            className="min-w-0 flex-1 truncate text-left text-sm font-medium"
            onClick={() => setRenameOpen(true)}
          >
            {heading}
          </button>
        ) : (
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{heading}</p>
            <p className="text-[11px] text-muted-foreground">
              {viewed === null ? pageTypeLabel({ ...(initial ?? { id: pageId, title: heading, version, kind }), title: heading }) : `第 ${viewed} 版`}
            </p>
          </div>
        )}
        {versionSelect}
        {viewed !== null && (
          <Button size="sm" variant="outline" className="h-8 shrink-0 px-2 text-xs" onClick={restore} disabled={actions.restore.isPending}>
            恢复这一版
          </Button>
        )}
        <Button variant="ghost" size="icon" className="size-9 shrink-0" onClick={() => setShareOpen(true)} aria-label="分享">
          <Share />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="size-9 shrink-0" aria-label="更多">
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => setRenameOpen(true)}>
              <Check /> 重命名
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setPermissionsOpen(true)}>
              <ShieldQuestionMark /> 权限
            </DropdownMenuItem>
            {detail && detail.viewer.canEdit && (
              <DropdownMenuItem onSelect={() => navigate(`/pages/${pageId}/compare`, { replace: overlay.onTop() })}>
                <History /> 对比版本
              </DropdownMenuItem>
            )}
            {detail && detail.viewer.canEdit && (
              <DropdownMenuItem onSelect={download}>
                <ExternalLink /> 下载整包
              </DropdownMenuItem>
            )}
            {url && (
              <DropdownMenuItem asChild>
                <a href={previewSrc(url, origin)} target="_blank" rel="noreferrer">
                  <ExternalLink /> 新窗口打开
                </a>
              </DropdownMenuItem>
            )}
            <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={remove}>
              <Trash /> 删除
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {((mobile && !inline) || manage) && <LinkStatus />}
      </header>

      <div className="flex min-h-0 flex-1 flex-col">
        {!url && previewError ? (
          <ErrorState error={previewError} onRetry={remint} />
        ) : url && detail ? (
          <PageShell
            pageId={detail.id}
            version={version}
            url={url}
            title={heading}
            capabilities={detail.capabilities}
            viewer={detail.viewer}
            readOnly={viewed !== null}
            me={{ id: me.data?.id ?? '', name: me.data?.displayName || me.data?.username || '' }}
            onArtifact={() => {
              setViewed(null)
              void page.refetch()
              remint()
            }}
            onUrlStale={() => remint()}
            permissionsOpen={permissionsOpen}
            onPermissionsOpenChange={setPermissionsOpen}
          />
        ) : (
          <Skeleton className="m-3 flex-1" />
        )}
      </div>
      {mobile && <div className="h-[env(safe-area-inset-bottom)] shrink-0" />}
      <PageShareDialog pageId={pageId} open={shareOpen} onOpenChange={setShareOpen} />

      <Dialog open={renameOpen} onOpenChange={setRenameOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>网页重命名</DialogTitle>
          </DialogHeader>
          <Input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={80} aria-label="网页名" />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenameOpen(false)}>
              取消
            </Button>
            <Button
              disabled={!title.trim() || title === detail?.title}
              onClick={() =>
                actions.rename.mutate(title.trim(), {
                  onSuccess: () => setRenameOpen(false),
                  onError: fail,
                })
              }
            >
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
