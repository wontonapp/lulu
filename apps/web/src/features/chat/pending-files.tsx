import type { ReactNode } from 'react'

import type { PendingSend } from '@/lib/pending-send'
import type { UploadItem } from '@/lib/upload-queue'

import { AttachmentTile, TileRow } from './attachment-tile'
import { BubbleStamp } from './bubble'
import { SendState } from './send-state'

/** The attachments of a sentence on its way: the same squares as in the input, each showing how far it is. */
export function PendingFiles({ items, files = [], status, error, onRetry, onDelete, bare = false, stamp }: {
  items: UploadItem[]
  files?: File[]
  status?: PendingSend['status']
  error?: string
  onRetry?: () => void
  onDelete?: () => void
  bare?: boolean
  stamp?: ReactNode
}): React.JSX.Element | null {
  const rows = items.length > 0 ? items : files.map((file, index) => ({ id: `file-${index}`, name: file.name, mime: file.type, blob: file, transform: 'none', state: 'uploading', offset: 0, size: file.size, error: undefined } as unknown as UploadItem))
  if (rows.length === 0) return null
  const failed = status === 'failed'
  const failure = error ?? rows.find((item) => item.state === 'failed')?.error ?? '没传上去'
  const reasons = new Map<string, string[]>()
  for (const item of rows) {
    if (item.state !== 'failed') continue
    const reason = item.error ?? '没传上去'
    reasons.set(reason, [...(reasons.get(reason) ?? []), item.name])
  }
  const tiles = rows.map((item) => (
          <AttachmentTile
            key={item.id}
            name={item.name}
            // A picture re-encoded for upload no longer draws from its bytes as named.
            type={item.transform === 'heic-webp-v1' ? '' : item.mime}
            blob={item.blob}
            {...(failed
              ? {}
              : item.state === 'failed'
                ? { state: 'failed' as const, ...(item.error ? { error: item.error } : {}), ...(onRetry && !status ? { onRetry } : {}) }
                : item.state === 'done'
                  ? {}
                  : { state: 'uploading' as const, percent: Math.min(100, Math.round((item.offset / Math.max(1, item.size)) * 100)) })}
          />
  ))
  return (
    <div className="mt-1.5 space-y-1">
      {bare ? (
        <div className={`relative ml-auto grid w-fit max-w-full gap-1.5 ${rows.length > 1 ? 'grid-cols-2' : ''}`}>
          {tiles}
          {status && !failed && (stamp ?? <BubbleStamp delivery={status === 'sending' ? 'sending' : status} variant="overlay" />)}
        </div>
      ) : (
        <TileRow>{tiles}</TileRow>
      )}
      {!status && [...reasons].map(([reason, names]) => (
        <p key={reason} className="text-[11px] text-destructive">{names.length === 1 ? names[0] : `${names.length} 个文件`}：{reason}</p>
      ))}
      {failed && <div className="flex justify-end"><SendState side="left" status="failed" error={failure} {...(onRetry ? { onRetry } : {})} {...(onDelete ? { onDelete } : {})} /></div>}
    </div>
  )
}