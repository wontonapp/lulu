import { formatBytes } from '@/lib/format'

import { useDeliveryPreview } from './data'
import { Failed, Waiting } from './frame'
import { ItemView, NoPreview } from './preview'
import type { Delivery, DeliveryItem, ItemPreview } from './types'

function Item({ item, preview, onRefresh }: { item: DeliveryItem; preview: ItemPreview | undefined; onRefresh: () => void }) {
  const url = preview ? preview.previewUrl : null
  return (
    <li className="space-y-2 rounded-lg border bg-card p-3">
      <p className="flex items-center justify-between gap-2 text-sm">
        <span className="min-w-0 truncate font-medium">{item.name}</span>
        <span className="shrink-0 text-xs text-muted-foreground">{formatBytes(item.bytes)}</span>
      </p>
      {preview ? (
        <ItemView
          url={url}
          kind={preview.kind}
          mime={item.mime}
          name={item.name}
          bytes={item.bytes}
          onRefresh={onRefresh}
        />
      ) : (
        <NoPreview name={item.name} bytes={item.bytes} />
      )}
    </li>
  )
}

/** Everything one delivery holds, previewed in place; the addresses last 15 minutes and are read when the page opens. */
export function DeliveryItems({ bountyId, delivery }: { bountyId: string; delivery: Delivery }) {
  const previews = useDeliveryPreview(bountyId, delivery.id, delivery.items !== undefined)
  if (delivery.items === undefined) return null
  if (previews.isPending) return <Waiting />
  if (previews.isError) return <Failed error={previews.error} onRetry={() => void previews.refetch()} />
  return (
    <ul className="space-y-3">
      {delivery.items.map((item) => (
        <Item key={item.id} item={item} preview={previews.data.find((one) => one.id === item.id)} onRefresh={() => void previews.refetch()} />
      ))}
    </ul>
  )
}
