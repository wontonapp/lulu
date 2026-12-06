import { ArrowLeft, Check, MoreHorizontal, ExternalLink, Share, ShieldQuestionMark, Trash, X } from '@/components/icons'
import { useEffect, useState } from 'react'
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
import { Skeleton } from '@/components/ui/skeleton'
import type { PageRef } from '@/features/agents/model'
import { describeError } from '@/lib/errors'
import { useIsMobile } from '@/hooks/use-media'
import { previewSrc, usePreviewOrigin } from '@/lib/preview'
import { cn } from '@/lib/utils'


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
  const page = usePage(pageId)
  const actions = usePageActions(pageId)
  const origin = usePreviewOrigin()
  const [shareOpen, setShareOpen] = useState(false)
  const [permissionsOpen, setPermissionsOpen] = useState(false)
  const [renameOpen, setRenameOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [url, setUrl] = useState<string | null>(null)
  const detail = page.data
  const version = detail?.version ?? initial?.version ?? 1
  const versions = detail?.versions ?? [{ version, createdAt: 0 }]
  const latest = detail?.version ?? version
  const kind: PageRef['kind'] = initial?.kind ?? 'page'
  const heading = detail?.title ?? initial?.title ?? ''

  useEffect(() => {
    if (detail) setTitle(detail.title)
  }, [detail])

  const remint = (alive = true): void => {
    actions.preview.mutateAsync('index.html').then(
      (next) => {
        if (alive) setUrl(next)
      },
      () => undefined,
    )
  }

  // The signed grant expires; mint one again whenever the shown version changes.
  useEffect(() => {
    setUrl(null)
    remint()
    return () => {
      remint(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageId, version])

  const fail = (failure: unknown): void => {
    const copy = describeError(failure)
    toast.error(copy.title, { description: copy.hint })
  }

  const remove = (): void => {
    if (!window.confirm(`删除“${heading}”？30 天后清掉。`)) return
    actions.remove.mutate(undefined, {
      onSuccess: () => {
        onClose()
        navigate('/pages')
      },
    })
  }

  const versionSelect = (
    <Select
      value={String(version)}
      onValueChange={(value) => {
        const target = Number(value)
        if (target !== version) {
          actions.restore.mutate(target, {
            onSuccess: () => toast.success(`已切到第 ${target} 版（存成一个新版本）`),
            onError: fail,
          })
        }
      }}
    >
      <SelectTrigger size="sm" className={cn('shrink-0', mobile ? 'h-8 w-20' : 'w-24')} aria-label="版本">
        <SelectValue />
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

  const openLink = url && (
    <Button variant="ghost" size="icon" className="size-9 shrink-0" asChild>
      <a href={previewSrc(url, origin)} target="_blank" rel="noreferrer" aria-label="在新窗口打开">
        <ExternalLink />
      </a>
    </Button>
  )

  return (
    <div className={mobile && !inline ? 'fixed inset-0 z-50 flex flex-col bg-background' : 'flex h-full min-h-0 flex-col bg-background md:border-l'}>
      <header className={cn('flex h-12 shrink-0 items-center gap-1 border-b', mobile ? 'pr-2 pl-1' : 'px-2')}>
        <Button
          variant="ghost"
          size="icon"
          className="size-9 shrink-0"
          onClick={onClose}
          aria-label={manage ? '返回网页列表' : mobile ? '返回' : '收起面板'}
        >
          {mobile || manage ? <ArrowLeft /> : <X />}
        </Button>
        {mobile ? (
          <>
            <button
              type="button"
              className="min-w-0 flex-1 truncate text-left text-sm font-medium"
              onClick={() => setRenameOpen(true)}
            >
              {heading}
            </button>
            {versionSelect}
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
                  <Check /> 改名
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setPermissionsOpen(true)}>
                  <ShieldQuestionMark /> 权限
                </DropdownMenuItem>
                {openLink && (
                  <DropdownMenuItem asChild>
                    <a href={previewSrc(url!, origin)} target="_blank" rel="noreferrer">
                      <ExternalLink /> 新窗口打开
                    </a>
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={remove}>
                  <Trash /> 删除
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        ) : (
          <>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{heading}</p>
              <p className="text-[11px] text-muted-foreground">
                {pageTypeLabel({ ...(initial ?? { id: pageId, title: heading, version, kind }), title: heading })} · 第 {version} 版
              </p>
            </div>
            {versionSelect}
            <Button variant="ghost" size="icon" className="size-9 shrink-0" onClick={() => setShareOpen(true)} aria-label="分享">
              <Share />
            </Button>
            {openLink}
            {manage && (
              <Button
                variant="ghost"
                size="icon"
                className="size-9 shrink-0 text-muted-foreground"
                aria-label="删除网页"
                onClick={remove}
              >
                <Trash />
              </Button>
            )}
          </>
        )}
      </header>

      {manage && !mobile && (
        <div className="flex shrink-0 gap-2 border-b px-3 py-2">
          <Input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={80} aria-label="网页名" className="h-8" />
          <Button
            size="sm"
            className="h-8"
            variant="outline"
            disabled={!title.trim() || title === detail?.title}
            onClick={() => actions.rename.mutate(title.trim())}
          >
            <Check /> 改名
          </Button>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col">
        {url && detail ? (
          <PageShell
            pageId={detail.id}
            url={url}
            title={heading}
            capabilities={detail.capabilities}
            onUrlStale={() => remint()}
            bare={mobile}
            {...(mobile ? { permissionsOpen, onPermissionsOpenChange: setPermissionsOpen } : {})}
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
            <DialogTitle>网页改名</DialogTitle>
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
