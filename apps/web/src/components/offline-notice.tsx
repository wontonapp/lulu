import { TriangleAlert } from '@/components/icons'

import { Button } from '@/components/ui/button'

/** Keeps the page and its navigation; only the data is missing. */
export function OfflineNotice({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex items-center gap-2 border-b border-warn/40 bg-card px-3 py-2 text-xs" role="status">
      <TriangleAlert className="size-4 shrink-0 text-warn" />
      <span className="min-w-0 flex-1">
        <span className="font-medium">网络断开了。</span>网络好了会自动刷新。
      </span>
      <Button size="sm" variant="outline" className="h-7" onClick={onRetry}>
        重试
      </Button>
    </div>
  )
}
