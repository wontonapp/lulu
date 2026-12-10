import { useEffect, useState, type ComponentType, type ReactNode } from 'react'

import { File as FileIcon, FileArchive, FileChart, FileCode, FileImage, FileSpreadsheet, FileText, TriangleAlert, X } from '@/components/icons'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'
import { useUpdateHold } from '@/lib/use-update-hold'

const KINDS: [RegExp, ComponentType<{ className?: string }>][] = [
  [/^(png|jpe?g|gif|webp|avif|heic|heif|svg|bmp|tiff?)$/, FileImage],
  [/^(zip|rar|7z|tar|gz|tgz|bz2|xz)$/, FileArchive],
  [/^(xlsx?|csv|tsv|numbers|ods)$/, FileSpreadsheet],
  [/^(pptx?|key|odp)$/, FileChart],
  [/^(pdf|docx?|txt|md|rtf|pages|odt|epub)$/, FileText],
  [/^(tsx?|jsx?|mjs|cjs|json|ya?ml|toml|html?|css|py|rs|go|java|kt|swift|c|h|cpp|sh|sql|xml)$/, FileCode],
]

function split(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf('.')
  return dot > 0 && dot < name.length - 1 ? { stem: name.slice(0, dot), ext: name.slice(dot + 1) } : { stem: name, ext: '' }
}

function useThumb(blob: Blob | undefined, type: string): [string | undefined, () => void] {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    if (!blob || !type.startsWith('image/')) return
    const next = URL.createObjectURL(blob)
    setUrl(next)
    return () => {
      URL.revokeObjectURL(next)
      setUrl(undefined)
    }
  }, [blob, type])
  // A picture the browser cannot draw (HEIC on most desktops) falls back to the file face.
  return [url, () => setUrl(undefined)]
}

const FAILED = 'absolute inset-0 grid place-items-center bg-background/70 text-destructive'

export interface TileState {
  state?: 'uploading' | 'failed'
  /** 0–100 while uploading; a spinner when the share is unknown. */
  percent?: number
  error?: string
}

/**
 * One attachment as a small square, before and while it is sent: a cropped
 * thumbnail for pictures, the type icon over the name for everything else.
 * The cross is always drawn because a phone has no hover, and sits inside the
 * square so a scrolling row cannot clip it.
 */
export function AttachmentTile({ name, type, blob, state, percent, error, onRemove, onRetry }: TileState & {
  name: string
  type: string
  blob?: Blob
  onRemove?: () => void
  onRetry?: () => void
}) {
  const [thumb, dropThumb] = useThumb(blob, type)
  const { stem, ext } = split(name)
  const Icon = KINDS.find(([test]) => test.test(ext.toLowerCase()))?.[1] ?? FileIcon
  const label = state === 'failed' ? `${name}，${error ?? '没传上去'}` : state === 'uploading' ? `${name}，正在上传${percent === undefined ? '' : ` ${percent}%`}` : name
  return (
    <div
      role="group"
      aria-label={label}
      title={label}
      data-upload={state}
      className={cn('relative size-16 shrink-0 overflow-hidden rounded-xl border bg-muted/60', state === 'failed' && 'border-destructive ring-1 ring-destructive')}
    >
      {thumb ? (
        <img src={thumb} alt="" onError={dropThumb} className="size-full object-cover" />
      ) : (
        <div className="flex size-full flex-col items-center justify-end gap-0.5 px-1.5 pb-1.5 text-center">
          <Icon className="size-6" />
          <span className="w-full truncate text-[10px] leading-3">{stem}</span>
          <span className="w-full truncate font-mono text-[9px] leading-3 text-muted-foreground uppercase">{ext || '文件'}</span>
        </div>
      )}
      {state === 'uploading' && (
        <div className="absolute inset-0 grid place-items-center bg-background/70 text-[11px] font-medium tabular-nums">
          {percent === undefined ? <Spinner className="size-5" /> : `${percent}%`}
        </div>
      )}
      {state === 'failed' &&
        (onRetry ? (
          <button
            type="button"
            onClick={onRetry}
            aria-label={`重试 ${name}`}
            className={cn(FAILED, 'outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset')}
          >
            <TriangleAlert className="size-5" />
          </button>
        ) : (
          // Nothing to press here: the sentence beside it carries retry, and the group's label already says what went wrong.
          <div aria-hidden className={FAILED}>
            <TriangleAlert className="size-5" />
          </div>
        ))}
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`移除 ${name}`}
          className="group/x absolute top-0 right-0 flex size-8 items-start justify-end p-1 outline-none"
        >
          <span className="grid size-4 place-items-center rounded-full bg-black/65 text-white group-hover/x:bg-black group-focus-visible/x:ring-2 group-focus-visible/x:ring-ring">
            <X className="size-2.5" />
          </span>
        </button>
      )}
    </div>
  )
}

/** A single row of tiles: more than fit scroll sideways, so the capsule never grows by more than one row. */
export function TileRow({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('flex gap-2 overflow-x-auto overscroll-x-contain [scrollbar-width:thin]', className)}>{children}</div>
}

/** The picked files of a composer, each one removable. */
export function FileTiles({ files, onRemove }: { files: File[]; onRemove: (index: number) => void }) {
  useUpdateHold(files.length > 0)
  if (files.length === 0) return null
  return (
    <TileRow>
      {files.map((file, index) => (
        <AttachmentTile key={`${file.name}-${file.size}-${file.lastModified}-${index}`} name={file.name} type={file.type} blob={file} onRemove={() => onRemove(index)} />
      ))}
    </TileRow>
  )
}

/** Files of a sentence on its way, when only the sentence as a whole knows how it is going. */
export function SentFileTiles({ files, status, className }: { files: File[]; status: 'sending' | 'delivered' | 'read' | 'failed'; className?: string }) {
  if (files.length === 0) return null
  return (
    <TileRow className={className}>
      {files.map((file, index) => (
        <AttachmentTile key={`${file.name}-${index}`} name={file.name} type={file.type} blob={file} {...(status === 'sending' ? { state: 'uploading' as const } : status === 'failed' ? { state: 'failed' as const } : {})} />
      ))}
    </TileRow>
  )
}
