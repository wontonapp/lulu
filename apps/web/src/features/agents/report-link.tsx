import { ArrowUpRight } from '@/components/icons'
import { Link, useLocation } from 'react-router'

import { cn } from '@/lib/utils'

/** Where a failure no retry can fix goes next: the feedback page, told which page it came from. */
export function ReportLink({ className }: { className?: string }) {
  const location = useLocation()
  return (
    <Link to="/feedback" state={{ from: `${location.pathname}${location.search}` }} className={cn('flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-destructive/25 bg-card px-2.5 text-xs text-foreground hover:bg-accent', className)}>
      <ArrowUpRight className="size-3" /> 去反馈
    </Link>
  )
}
