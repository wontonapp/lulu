import { useEffect, useState } from 'react'

import { ChevronLeft, ChevronRight, Download, X } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { deliverableUrl } from '@/lib/deliverable-url'
import { useOverlayHistory } from '@/lib/overlay-history'
import type { Deliverable } from '@/lib/types'

/** Full-size look at a set of drawn versions: arrows and a page count instead of one dead-end file. */
export function ImageViewer({ images, start, onClose }: { images: Deliverable[]; start: number; onClose: () => void }) {
  const last = Math.max(0, images.length - 1)
  const [at, setAt] = useState(() => Math.min(Math.max(start, 0), last))
  const { close } = useOverlayHistory(images.length > 0, onClose)
  useEffect(() => setAt((value) => Math.min(Math.max(value, 0), last)), [last])

  useEffect(() => {
    if (images.length === 0) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        close()
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        setAt((value) => Math.max(0, value - 1))
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault()
        setAt((value) => Math.min(last, value + 1))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [images.length, last, close])

  const image = images[at]
  if (!image) return null
  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-background/95 backdrop-blur" role="dialog" aria-modal="true" aria-label="看图">
      <header className="flex h-(--bar) shrink-0 items-center gap-2 px-2 pt-[env(safe-area-inset-top)]">
        <span className="min-w-0 flex-1 truncate pl-2 text-sm">{image.name}</span>
        {images.length > 1 && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{at + 1} / {images.length}</span>}
        <Button variant="ghost" size="icon" className="size-9 shrink-0" asChild>
          <a href={`${deliverableUrl(image)}?download=1`} aria-label="下载">
            <Download />
          </a>
        </Button>
        <Button variant="ghost" size="icon" className="size-9 shrink-0" onClick={close} aria-label="关闭" data-back>
          <X />
        </Button>
      </header>
      <div className="relative flex min-h-0 flex-1 items-center justify-center p-2 pb-4" onClick={(event) => { if (event.target === event.currentTarget) close() }}>
        <img src={deliverableUrl(image)} alt={image.name} className="max-h-full max-w-full object-contain" />
        {at > 0 && (
          <Button variant="secondary" size="icon" className="absolute left-2 size-9 rounded-full opacity-90" onClick={() => setAt((value) => Math.max(0, value - 1))} aria-label="上一张">
            <ChevronLeft />
          </Button>
        )}
        {at < last && (
          <Button variant="secondary" size="icon" className="absolute right-2 size-9 rounded-full opacity-90" onClick={() => setAt((value) => Math.min(last, value + 1))} aria-label="下一张">
            <ChevronRight />
          </Button>
        )}
      </div>
    </div>
  )
}
