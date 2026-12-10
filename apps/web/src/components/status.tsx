import { cn } from '@/lib/utils'

export const STATUS_COPY: Record<string, string> = {
  queued: '排队中',
  running: '进行中',
  waiting_user: '等你回复',
  interrupted: '被打断',
  done: '已完成',
  failed: '失败',
  cancelled: '已停止',
}

const DOT: Record<string, string> = {
  queued: 'bg-transparent ring-[1.5px] ring-info ring-inset',
  running: 'bg-seal animate-breathe',
  waiting_user: 'bg-warn',
  interrupted: 'bg-warn',
  done: 'bg-ok',
  failed: 'bg-destructive',
  cancelled: 'bg-muted-foreground/50',
}

export function StatusDot({ status, className }: { status: string | null | undefined; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn('inline-block size-2 shrink-0 rounded-full', DOT[status ?? ''] ?? 'bg-muted-foreground/40', className)}
    />
  )
}

export function StatusLabel({ status, errorCategory, className }: { status: string | null | undefined; errorCategory?: string | null; className?: string }) {
  if (!status) return null
  const stepLimit = status === 'failed' && errorCategory === 'step_limit'
  const quota = status === 'failed' && errorCategory === 'quota_exceeded'
  return (
    <span data-tone={stepLimit ? 'neutral' : quota ? 'limit' : undefined} className={cn('inline-flex items-center gap-1.5 text-xs text-muted-foreground', className)}>
      <StatusDot status={status} className={stepLimit ? 'bg-muted-foreground/50' : quota ? 'bg-warn' : undefined} />
      {stepLimit ? '步数用完' : quota ? '用量到上限' : STATUS_COPY[status] ?? status}
    </span>
  )
}
