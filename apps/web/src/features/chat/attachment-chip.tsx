import { Paperclip } from '@/components/icons'
import { useMemo, useState, type ReactNode } from 'react'

import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { dropOnSignOut, keptEpoch } from '@/lib/kept'
import { useOverlayHistory } from '@/lib/overlay-history'
import { cn } from '@/lib/utils'

// Pictures already seen, kept as object URLs: the server asks to be checked
// with on every load, so the same address would wait on the network again each
// time the page comes back, and the frame would stand empty until it answers.
const seen = new Map<string, string>()
const MOST = 60

/** The kept copy, counted as just used so the pictures on screen are the last to go. */
function seenPicture(src: string): string | undefined {
  const url = seen.get(src)
  if (url === undefined) return undefined
  seen.delete(src)
  seen.set(src, url)
  return url
}

async function keepPicture(src: string): Promise<void> {
  if (seen.has(src)) return
  const signedIn = keptEpoch()
  const response = await fetch(src).catch(() => null)
  if (!response?.ok) return
  const blob = await response.blob().catch(() => null)
  // Signed out, or someone else signed in, while it was on its way.
  if (!blob || signedIn !== keptEpoch() || seen.has(src)) return
  seen.set(src, URL.createObjectURL(blob))
  if (seen.size > MOST) {
    const [oldest, old] = seen.entries().next().value!
    seen.delete(oldest)
    URL.revokeObjectURL(old)
  }
}

dropOnSignOut(() => {
  for (const url of seen.values()) URL.revokeObjectURL(url)
  seen.clear()
})

const IMAGE = /\.(png|jpe?g|gif|webp|avif|heic|heif)$/i

/**
 * An upload in the thread: images are a thumbnail that opens full size, other
 * files keep the name capsule. Only attachments of the task's uploads folder.
 */
export function AttachmentChip({ taskId, path, bare = false, square = false, overlay }: { taskId: string | null; path: string; bare?: boolean; square?: boolean; overlay?: ReactNode }) {
  const [open, setOpen] = useState(false)
  const view = useOverlayHistory(open, () => setOpen(false))
  const name = path.split('/').pop() ?? path
  const src = taskId && IMAGE.test(path) ? `/api/tasks/${encodeURIComponent(taskId)}/files/content?path=${encodeURIComponent(path)}` : ''
  // Fixed while the address is the same: swapping it under a shown picture would blink.
  const thumb = useMemo(() => seenPicture(src) ?? src, [src])
  if (!src) {
    if (bare) {
      return (
        <span className={cn('relative grid max-h-64 min-h-28 place-items-center overflow-hidden rounded-xl border bg-muted/40', square ? 'aspect-square w-full' : 'w-60')}>
          <Paperclip className="size-5 text-muted-foreground" />
          {overlay}
        </span>
      )
    }
    return (
      <span className="inline-flex max-w-full min-w-0 items-center gap-1 rounded border bg-card px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
        <Paperclip className="size-3 shrink-0" />
        {/* Not a way into the file, so the name folds and keeps its ending. */}
        <span className="min-w-0">{name}</span>
      </span>
    )
  }
  return (
    <>
      {/* One frame for every picture, there before it loads: a tall screenshot arriving late must not push the lines under it. */}
      <button type="button" className={cn('relative block max-w-full overflow-hidden rounded-xl border bg-card text-left', square ? 'aspect-square w-full' : bare ? 'w-60' : 'w-[220px]')} onClick={() => setOpen(true)} aria-label={`看大图：${name}`}>
        <img src={thumb} alt="" width={240} height={192} loading="lazy" onLoad={() => void keepPicture(src)} className={cn('block w-full bg-muted object-cover', square ? 'h-full' : bare ? 'max-h-64' : 'h-44 md:h-28')} />
        {!bare && <span className="block truncate px-2 py-1 font-mono text-[11px] text-muted-foreground">{name}</span>}
        {overlay}
      </button>
      <Dialog open={open} onOpenChange={(next) => (next ? setOpen(true) : view.close())}>
        <DialogContent className="max-w-[95vw] sm:max-w-3xl">
          <DialogTitle className="truncate pr-7 font-mono text-xs text-muted-foreground">{name}</DialogTitle>
          <img src={src} alt={name} className="mx-auto max-h-[calc(100dvh-2*max(1rem,var(--safe-top),var(--safe-bottom))-6rem)] w-auto rounded" />
        </DialogContent>
      </Dialog>
    </>
  )
}
