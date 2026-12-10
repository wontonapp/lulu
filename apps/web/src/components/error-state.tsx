import { ChevronRight, RotateCw, TriangleAlert } from '@/components/icons-core'
import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { describeError, type ErrorCopy } from '@/lib/errors'
import { isApiError } from '@/lib/api'
import { routePattern, track } from '@/lib/track'
import { cn } from '@/lib/utils'

export function ErrorDetails({ detail }: { detail: string | undefined }) {
  const [open, setOpen] = useState(false)
  if (!detail) return null
  return (
    <div className="text-xs text-muted-foreground">
      <button type="button" aria-expanded={open} className="inline-flex items-center gap-0.5 hover:text-foreground" onClick={() => setOpen((v) => !v)}>
        <ChevronRight className={cn('size-3 transition-transform', open && 'rotate-90')} />
        详情
      </button>
      {open && <pre className="mt-1 max-h-40 overflow-auto rounded bg-muted p-2 font-mono text-[11px] whitespace-pre-wrap">{detail}</pre>}
    </div>
  )
}

/** Full-area failure: one plain sentence, what to do, retry, folded details. */
export function ErrorState({
  error,
  copy,
  onRetry,
  className,
  compact,
}: {
  error?: unknown
  copy?: ErrorCopy
  onRetry?: () => void
  className?: string
  compact?: boolean
}) {
  const text = copy ?? describeError(error)
  const code = isApiError(error) ? error.code : 'unknown'
  useEffect(() => {
    track('error.shown', { code, route: routePattern(location.pathname) })
  }, [code])
  return (
    <div data-error-state className={cn('flex flex-col items-start gap-2', !compact && 'mx-auto max-w-sm items-center py-10 text-center', className)}>
      <div className="flex items-center gap-2 text-sm font-medium" data-kubai-trigger>
        <TriangleAlert className="size-4 text-destructive" />
        {text.title}
      </div>
      <p className="text-sm text-muted-foreground">{text.hint}</p>
      <div className={cn('flex flex-col gap-2', !compact && 'items-center')}>
        {onRetry && (
          <Button size="sm" variant="outline" onClick={() => { track('error.retry', { code, route: routePattern(location.pathname) }); onRetry() }}>
            <RotateCw /> 重试
          </Button>
        )}
        <ErrorDetails detail={text.detail} />
      </div>
    </div>
  )
}
