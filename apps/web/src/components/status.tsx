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

export function StatusLabel({ status, className }: { status: string | null | undefined; className?: string }) {
  if (!status) return null
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-xs text-muted-foreground', className)}>
      <StatusDot status={status} />
      {STATUS_COPY[status] ?? status}
    </span>
  )
}
