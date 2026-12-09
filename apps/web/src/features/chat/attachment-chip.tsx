import { Paperclip } from '@/components/icons'
import { useMemo, useState } from 'react'

import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { dropOnSignOut, keptEpoch } from '@/lib/kept'
import { useOverlayHistory } from '@/lib/overlay-history'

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
export function AttachmentChip({ taskId, path }: { taskId: string | null; path: string }) {
  const [open, setOpen] = useState(false)
  const view = useOverlayHistory(open, () => setOpen(false))
  const name = path.split('/').pop() ?? path
  const src = taskId && IMAGE.test(path) ? `/api/tasks/${encodeURIComponent(taskId)}/files/content?path=${encodeURIComponent(path)}` : ''
  // Fixed while the address is the same: swapping it under a shown picture would blink.
  const thumb = useMemo(() => seenPicture(src) ?? src, [src])
  if (!src) {
    return (
      <span className="inline-flex max-w-full min-w-0 items-center gap-1 rounded border bg-card px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
        <Paperclip className="size-3 shrink-0" />
        {/* Not a way into the file, so the name folds and keeps its ending. */}
        <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
      </span>
    )
  }
  return (
    <>
      {/* One frame for every picture, there before it loads: a tall screenshot arriving late must not push the lines under it. */}
      <button type="button" className="block w-[220px] max-w-full overflow-hidden rounded-xl border bg-card text-left" onClick={() => setOpen(true)} aria-label={`看大图：${name}`}>
        <img src={thumb} alt="" width={220} height={176} loading="lazy" onLoad={() => void keepPicture(src)} className="block h-44 w-full bg-muted object-cover md:h-28" />
        <span className="block truncate px-2 py-1 font-mono text-[11px] text-muted-foreground">{name}</span>
      </button>
      <Dialog open={open} onOpenChange={(next) => (next ? setOpen(true) : view.close())}>
        <DialogContent className="max-w-[95vw] sm:max-w-3xl">
          <DialogTitle className="font-mono text-xs text-muted-foreground">{name}</DialogTitle>
          <img src={src} alt={name} className="mx-auto max-h-[78vh] w-auto rounded" />
        </DialogContent>
      </Dialog>
    </>
  )
}
