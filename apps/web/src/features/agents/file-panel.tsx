import { ArrowLeft, Download, FileText, X } from '@/components/icons'
import { useQuery } from '@tanstack/react-query'

import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Markdown } from '@/features/markdown'
import { useIsMobile } from '@/hooks/use-media'
import { apiFetch } from '@/lib/api'
import { describeError } from '@/lib/errors'
import { formatBytes } from '@/lib/format'
import { cn } from '@/lib/utils'

export interface OpenedFile {
  name: string
  size: number
  mime: string
  path?: string
  deliverableId?: string
}

function fileUrl(file: OpenedFile, taskId: string | null, download = false): string | null {
  if (file.deliverableId) return `/api/deliverables/id/${encodeURIComponent(file.deliverableId)}/download${download ? `?download=1` : ''}`
  if (file.path && taskId) return `/api/tasks/${encodeURIComponent(taskId)}/files/${download ? 'download' : 'content'}?path=${encodeURIComponent(file.path)}`
  return null
}

const ext = (name: string): string => /\.([A-Za-z0-9]{1,6})$/.exec(name)?.[1]?.toLowerCase() ?? ''

/** One deliverable or file in the right column / full screen. */
export function FilePanel({ file, taskId, onClose }: { file: OpenedFile; taskId: string | null; onClose: () => void }) {
  const mobile = useIsMobile()
  const url = fileUrl(file, taskId)
  const extension = ext(file.name)
  const image = file.mime.startsWith('image/') || /^(png|jpe?g|gif|webp|svg|avif)$/.test(extension)
  const pdf = file.mime === 'application/pdf' || extension === 'pdf'
  const text = !image && !pdf && (file.mime.startsWith('text/') || /^(txt|md|json|csv|tsv|log|ya?ml|html?|css|js|ts)$/.test(extension))
  const body = useQuery({
    queryKey: ['file-view', url],
    enabled: text && !!url,
    queryFn: async () => {
      return (await apiFetch(url!)).text()
    },
  })

  return (
    <div className={mobile ? 'fixed inset-0 z-50 flex flex-col bg-background' : 'flex h-full min-h-0 flex-col border-l bg-background'}>
      <header className="flex h-12 shrink-0 items-center gap-1 border-b px-2">
        <Button variant="ghost" size="icon" className="size-9 shrink-0" onClick={onClose} aria-label={mobile ? '返回' : '收起面板'}>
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
      </header>
      <div className={cn('min-h-0 flex-1', !image && !pdf && 'overflow-y-auto p-4')}>
        {!url ? (
          <div className="grid h-full place-items-center text-sm text-muted-foreground">
            <FileText className="size-6" />
          </div>
        ) : image ? (
          <img src={url} alt={file.name} className="max-h-full w-full object-contain" />
        ) : pdf ? (
          <iframe src={url} title={file.name} className="size-full border-0 bg-white" />
        ) : text ? (
          body.isPending ? (
            <Skeleton className="h-40 w-full" />
          ) : body.isError ? (
            <p className="text-sm text-destructive">{describeError(body.error).title}</p>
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
