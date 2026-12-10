import { ChevronRight } from '@/components/icons'
import { cn } from '@/lib/utils'
import { useState, type ReactNode } from 'react'

/** One disclosure row for handled notice groups and safety history. */
export function FoldGroup({ icon, title, aside, children, className }: { icon: ReactNode; title: ReactNode; aside?: ReactNode; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <details className={cn('border-b last:border-b-0', className)} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary data-plain className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-xs">
        {icon}
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {aside}
        <ChevronRight className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} />
      </summary>
      {children}
    </details>
  )
}
