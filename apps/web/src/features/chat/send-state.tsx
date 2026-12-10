import { Check, CheckCheck, CircleAlert, Clock } from '@/components/icons'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'

/** Telegram-shaped message state: pending, sent, read, or failed with actions. */
export function SendState({
  status,
  error,
  onRetry,
  onDelete,
  className,
  side = 'bottom',
}: {
  status: 'sending' | 'delivered' | 'read' | 'failed'
  error?: string
  onRetry?: () => void
  onDelete?: () => void
  className?: string
  side?: 'top' | 'bottom' | 'left' | 'right'
}) {
  if (status === 'sending') return <Clock className={cn('size-3 text-muted-foreground', className)} aria-label="发送中" />
  if (status === 'delivered') return <Check className={cn('size-3 text-muted-foreground', className)} aria-label="已送达" />
  if (status === 'read') return <CheckCheck className={cn('size-3 text-info', className)} aria-label="已读" />
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label="没发出去" className={cn('shrink-0 text-destructive', className)}>
          <CircleAlert className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side={side} className="w-44">
        {error && <p className="px-2 py-1 text-xs text-muted-foreground">{error}</p>}
        {onRetry && <DropdownMenuItem onSelect={onRetry}>重新发送</DropdownMenuItem>}
        {onDelete && <DropdownMenuItem onSelect={onDelete} className="text-destructive">删除</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
