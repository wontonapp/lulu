import type { UploadItem } from '@/lib/upload-queue'

import { AttachmentTile, TileRow } from './attachment-tile'

/** The attachments of a sentence on its way: the same squares as in the input, each showing how far it is. */
export function PendingFiles({ items, onRetry }: { items: UploadItem[]; onRetry?: (item: UploadItem) => void }): React.JSX.Element | null {
  if (items.length === 0) return null
  // One line per reason: nine files that hit the same wall say so once.
  const reasons = new Map<string, string[]>()
  for (const item of items) {
    if (item.state !== 'failed') continue
    const reason = item.error ?? '没传上去'
    reasons.set(reason, [...(reasons.get(reason) ?? []), item.name])
  }
  return (
    <div className="mt-1.5 space-y-1">
      <TileRow>
        {items.map((item) => (
          <AttachmentTile
            key={item.id}
            name={item.name}
            // A picture re-encoded for upload no longer draws from its bytes as named.
            type={item.transform === 'heic-webp-v1' ? '' : item.mime}
            blob={item.blob}
            {...(item.state === 'failed'
              ? { state: 'failed' as const, ...(item.error ? { error: item.error } : {}), ...(onRetry ? { onRetry: () => onRetry(item) } : {}) }
              : item.state === 'done'
                ? {}
                : { state: 'uploading' as const, percent: Math.min(100, Math.round((item.offset / Math.max(1, item.size)) * 100)) })}
          />
        ))}
      </TileRow>
      {[...reasons].map(([reason, names]) => (
        <p key={reason} className="text-[11px] text-destructive [overflow-wrap:anywhere]">{names.length === 1 ? names[0] : `${names.length} 个文件`}：{reason}</p>
      ))}
    </div>
  )
}
