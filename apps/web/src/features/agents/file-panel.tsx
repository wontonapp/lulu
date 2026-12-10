import { ArrowLeft, ChevronLeft, ChevronRight, Download, FileText, RotateCw, X } from '@/components/icons'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState } from '@/components/error-state'
import { LinkStatus } from '@/components/network-status'
import { Markdown } from '@/features/markdown'
import { useIsMobile } from '@/hooks/use-media'
import { apiFetch } from '@/lib/api'
import { describeError } from '@/lib/errors'
import { formatBytes } from '@/lib/format'
import { useOverlayHistory } from '@/lib/overlay-history'
import { cn } from '@/lib/utils'

export interface OpenedFile {
  name: string
  size: number
  mime: string
  path?: string
  deliverableId?: string
}

const ext = (name: string): string => /\.([A-Za-z0-9]{1,6})$/.exec(name)?.[1]?.toLowerCase() ?? ''
const office = (name: string): boolean => /^(doc|docx|xls|xlsx|ppt|pptx|odt|ods|odp)$/.test(ext(name))

function fileUrl(file: OpenedFile, taskId: string | null, download = false): string | null {
  if (file.deliverableId) {
    const base = `/api/deliverables/id/${encodeURIComponent(file.deliverableId)}`
    return download ? `${base}/download` : office(file.name) ? `${base}/preview` : `${base}/download`
  }
  if (file.path && taskId) return `/api/tasks/${encodeURIComponent(taskId)}/files/${download ? 'download' : 'content'}?path=${encodeURIComponent(file.path)}`
  return null
}

function OfficePreview({ file, taskId }: { file: OpenedFile; taskId: string | null }) {
  const [page, setPage] = useState(1)
  const [src, setSrc] = useState<string | null>(null)
  const [pages, setPages] = useState(1)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null)
  const [attempt, setAttempt] = useState(0)
  const shown = useRef<string | null>(null)
  const base = file.deliverableId
    ? `/api/deliverables/id/${encodeURIComponent(file.deliverableId)}/preview`
    : file.path && taskId
      ? `/api/tasks/${encodeURIComponent(taskId)}/files/preview-image?path=${encodeURIComponent(file.path)}`
      : null
  useEffect(() => {
    if (!base) return
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    void apiFetch(`${base}${base.includes('?') ? '&' : '?'}page=${page}`, { signal: controller.signal, timeoutMs: 135_000 })
      .then(async (response) => {
        const count = Number(response.headers.get('x-page-count') ?? '1') || 1
        const current = Number(response.headers.get('x-page') ?? String(page)) || page
        const blob = await response.blob()
        if (controller.signal.aborted) return
        const url = URL.createObjectURL(blob)
        if (shown.current) URL.revokeObjectURL(shown.current)
        shown.current = url
        setPages(count)
        setSrc(url)
        setLoading(false)
        if (current !== page) setPage(current)
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return
        setError(failure)
        setLoading(false)
      })
    return () => controller.abort()
  }, [attempt, base, page])
  useEffect(() => () => { if (shown.current) URL.revokeObjectURL(shown.current) }, [])
  return (
    <div className="flex h-full flex-col">
      <div className="grid min-h-0 flex-1 place-items-center overflow-auto bg-muted/40 p-2">
        {error ? (
          <ErrorState compact error={error} onRetry={() => setAttempt((n) => n + 1)} />
        ) : loading || !src ? (
          <Skeleton className="h-64 w-full" />
        ) : (
          <img src={src} alt={file.name} className="max-h-full max-w-full bg-white object-contain" />
        )}
      </div>
      {pages > 1 && !error && (
        <div className="flex shrink-0 items-center justify-center gap-3 border-t py-2 text-xs">
          <Button variant="ghost" size="icon" className="size-8" disabled={page === 1} onClick={() => setPage((n) => n - 1)} aria-label="上一页">
            <ChevronLeft />
          </Button>
          {page}/{pages}
          <Button variant="ghost" size="icon" className="size-8" disabled={page === pages} onClick={() => setPage((n) => n + 1)} aria-label="下一页">
            <ChevronRight />
          </Button>
        </div>
      )}
    </div>
  )
}

/** One deliverable or file in the right column / full screen. */
export function FilePanel({ file, taskId, onClose }: { file: OpenedFile; taskId: string | null; onClose: () => void }) {
  const mobile = useIsMobile()
  const overlay = useOverlayHistory(mobile, onClose)
  const base = fileUrl(file, taskId)
  const [retry, setRetry] = useState(0)
  const [broken, setBroken] = useState(false)
  const url = base === null ? null : retry === 0 ? base : `${base}${base.includes('?') ? '&' : '?'}retry=${retry}`
  // The panel is reused when another file is opened in it.
  useEffect(() => {
    setBroken(false)
    setRetry(0)
  }, [base])
  const again = (): void => {
    setBroken(false)
    setRetry((value) => value + 1)
  }
  const extension = ext(file.name)
  const image = file.mime.startsWith('image/') || /^(png|jpe?g|gif|webp|svg|avif)$/.test(extension)
  const officeDoc = office(file.name)
  const pdf = !officeDoc && (file.mime === 'application/pdf' || ext(file.name) === 'pdf')
  const text = !image && !pdf && (file.mime.startsWith('text/') || /^(txt|md|json|csv|tsv|log|ya?ml|html?|css|js|ts)$/.test(extension))
  const body = useQuery({
    queryKey: ['file-view', url],
    enabled: text && !!url,
    queryFn: async () => {
      return (await apiFetch(url!)).text()
    },
  })

  return (
    <div {...(mobile ? { role: 'dialog', 'aria-modal': true, 'aria-label': file.name } : {})} className={mobile ? 'fixed inset-0 z-50 flex flex-col bg-background' : 'flex h-full min-h-0 flex-col border-l bg-background'}>
      <header className="flex h-(--bar) shrink-0 items-center gap-1 border-b px-2 pt-[env(safe-area-inset-top)]">
        <Button variant="ghost" size="icon" className="size-9 shrink-0" onClick={overlay.close} aria-label={mobile ? '返回' : '收起面板'} {...(mobile ? { 'data-back': true } : {})}>
          {mobile ? <ArrowLeft /> : <X />}
        </Button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{file.name}</p>
          <p className="text-[11px] text-muted-foreground">{formatBytes(file.size)}</p>
        </div>
        {url && (
          <Button variant="ghost" size="icon" className="size-9 shrink-0" asChild>
            <a href={fileUrl(file, taskId, true) ?? url} aria-label="下载">
              <Download />
            </a>
          </Button>
        )}
        {mobile && <LinkStatus />}
      </header>
      <div className={cn('min-h-0 flex-1', !image && !pdf && !officeDoc && 'overflow-y-auto p-4')}>
        {!url ? (
          <div className="grid h-full place-items-center text-sm text-muted-foreground">
            <FileText className="size-6" />
          </div>
        ) : image ? (
          broken ? (
            <div className="grid h-full place-items-center gap-2 text-sm text-muted-foreground">
              图没加载出来
              <Button size="sm" variant="outline" onClick={again}>
                <RotateCw className="size-3.5" /> 重试
              </Button>
            </div>
          ) : (
            <img src={url} alt={file.name} className="max-h-full w-full object-contain" onError={() => setBroken(true)} />
          )
        ) : officeDoc ? (
          <OfficePreview key={url ?? file.name} file={file} taskId={taskId} />
        ) : pdf ? (
          <iframe src={url} title={file.name} className="size-full border-0 bg-white" />
        ) : text ? (
          body.isPending ? (
            <Skeleton className="h-40 w-full" />
          ) : body.isError ? (
            <div className="flex items-center gap-2 text-sm text-destructive">
              <span className="min-w-0 flex-1">{describeError(body.error).title}</span>
              <Button size="sm" variant="outline" onClick={() => void body.refetch()}>
                <RotateCw className="size-3.5" /> 重试
              </Button>
            </div>
          ) : extension === 'md' ? (
            <Markdown mode="static" className="md">
              {body.data}
            </Markdown>
          ) : (
            <pre className="font-mono text-xs leading-relaxed whitespace-pre-wrap">{body.data}</pre>
          )
        ) : (
          <div className="grid h-full place-items-center gap-3 text-center text-sm text-muted-foreground">
            <FileText className="size-8" />
            这种文件适合下载来看
            <Button size="sm" asChild>
              <a href={fileUrl(file, taskId, true) ?? url}>下载</a>
            </Button>
          </div>
        )}
      </div>
      {mobile && <div className="h-[env(safe-area-inset-bottom)] shrink-0" />}
    </div>
  )
}
