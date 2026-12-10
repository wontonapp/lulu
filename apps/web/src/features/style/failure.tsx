import type { ReactNode } from 'react'

import { ErrorDetails } from '@/components/error-state'
import { RotateCw, TriangleAlert } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { describeCategory } from '@/lib/errors'

import type { StyleView } from './data'

/**
 * A failed extraction in plain words, the buttons in one row (retry first, the
 * caller's own after it) and the category and the server's text folded below.
 */
export function StyleFailure({ style, busy, onRetry, children }: { style: StyleView; busy: boolean; onRetry: () => void; children?: ReactNode }) {
  const detail = [style.category, style.message].filter(Boolean).join(' · ')
  const copy = describeCategory(style.category, detail || undefined)
  return (
    <div className="space-y-2" data-style-status="failed">
      <div className="flex items-center gap-2 text-sm font-medium"><TriangleAlert className="size-4 shrink-0 text-destructive" />{copy.title}</div>
      <p className="text-sm text-muted-foreground">{copy.hint}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" disabled={busy} data-action="retry" onClick={onRetry}><RotateCw /> 重试</Button>
        {children}
      </div>
      <ErrorDetails detail={copy.detail} />
    </div>
  )
}
