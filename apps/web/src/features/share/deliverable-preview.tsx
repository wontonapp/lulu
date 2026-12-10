import { useQuery } from '@tanstack/react-query'
import { Download } from '@/components/icons'
import { Markdown } from '@/features/markdown'

import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { deliverableUrl } from '@/lib/deliverable-url'
import { HtmlFrame, selfContained } from '@/features/computer/html-frame'
import { apiFetch } from '@/lib/api'
import { useOverlayHistory } from '@/lib/overlay-history'
import type { Deliverable } from '@/lib/types'

const PICTURE = /\.(png|jpe?g|gif|webp|svg|avif)$/i
const MARKDOWN = /\.(md|markdown)$/i
const HTML = /\.html?$/i
const TEXT = /\.(md|markdown|txt|text|log|csv|tsv|json|ya?ml|toml|py|js|ts|sh|sql|html?)$/i
/** Past this a shared viewer is better served by the download button. */
const MAX_TEXT = 512 * 1024

function nameOf(deliverable: Deliverable): string {
  return deliverable.name || deliverable.path
}

/** Whether a shared deliverable can be read in place instead of downloaded. */
export function canPreview(deliverable: Deliverable): boolean {
  const name = nameOf(deliverable)
  if (PICTURE.test(name) || deliverable.mime?.startsWith('image/')) return true
  return TEXT.test(name) && deliverable.size <= MAX_TEXT
}

function Body({ deliverable, token }: { deliverable: Deliverable; token?: string }) {
  const name = nameOf(deliverable)
  const url = deliverableUrl(deliverable, token)
  const picture = PICTURE.test(name) || deliverable.mime?.startsWith('image/')
  const text = useQuery({
    queryKey: ['deliverable-text', url],
    queryFn: () => apiFetch(url).then((response) => response.text()),
    enabled: !picture,
    retry: false,
  })
  if (picture) {
    return (
      <div className="grid min-h-0 flex-1 place-items-center overflow-auto rounded-md bg-muted/40 p-3">
        <img src={url} alt={name} className="max-h-[70dvh] max-w-full rounded border bg-white object-contain" />
      </div>
    )
  }
  if (text.isPending) return <Skeleton className="h-64 w-full" />
  if (text.isError) return <ErrorState error={text.error} onRetry={() => void text.refetch()} />
  if (HTML.test(name) && selfContained(text.data)) {
    return (
      <div className="flex h-[70dvh] min-h-0 flex-col overflow-hidden rounded-md border">
        <HtmlFrame html={text.data} title={name} />
      </div>
    )
  }
  return (
    <div className="max-h-[70dvh] min-h-0 overflow-auto">
      {MARKDOWN.test(name) ? (
        <Markdown mode="static" className="md">
          {text.data}
        </Markdown>
      ) : (
        <pre className="font-mono text-xs leading-relaxed whitespace-pre-wrap">{text.data}</pre>
      )}
    </div>
  )
}

export function DeliverablePreview({ deliverable, token, onClose }: { deliverable: Deliverable | null; token?: string; onClose: () => void }) {
  const view = useOverlayHistory(!!deliverable, onClose)
  return (
    <Dialog open={!!deliverable} onOpenChange={(open) => !open && view.close()}>
      <DialogContent aria-describedby={undefined} className="flex flex-col gap-3 sm:max-w-3xl">
        {deliverable && (
          <>
            <DialogHeader className="flex-row items-center gap-2 pr-8 [--dialog-title-pl:0px] [--dialog-title-pr:0px]">
              <DialogTitle className="min-w-0 flex-1 truncate text-base">{nameOf(deliverable)}</DialogTitle>
              <Button variant="outline" size="sm" asChild>
                <a href={deliverableUrl(deliverable, token)} download={nameOf(deliverable)}>
                  <Download /> 下载
                </a>
              </Button>
            </DialogHeader>
            <Body deliverable={deliverable} token={token} />
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
