import { Paperclip } from '@/components/icons'
import { useState } from 'react'

import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'

const IMAGE = /\.(png|jpe?g|gif|webp|avif|heic|heif)$/i

/**
 * An upload in the thread: images are a thumbnail that opens full size, other
 * files keep the name capsule. Only attachments of the task's uploads folder.
 */
export function AttachmentChip({ taskId, path }: { taskId: string | null; path: string }) {
  const [open, setOpen] = useState(false)
  const name = path.split('/').pop() ?? path
  const src = taskId && IMAGE.test(path) ? `/api/tasks/${encodeURIComponent(taskId)}/files/content?path=${encodeURIComponent(path)}` : ''
  if (!src) {
    return (
      <span className="inline-flex items-center gap-1 rounded border bg-card px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
        <Paperclip className="size-3" />
        {name}
      </span>
    )
  }
  return (
    <>
      <button type="button" className="overflow-hidden rounded-lg border bg-muted" onClick={() => setOpen(true)} aria-label={`看大图：${name}`}>
        <img src={src} alt={name} loading="lazy" className="size-16 object-cover" />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-[95vw] sm:max-w-3xl">
          <DialogTitle className="font-mono text-xs text-muted-foreground">{name}</DialogTitle>
          <img src={src} alt={name} className="mx-auto max-h-[78vh] w-auto rounded" />
        </DialogContent>
      </Dialog>
    </>
  )
}
