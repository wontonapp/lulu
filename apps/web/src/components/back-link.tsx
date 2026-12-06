import { ArrowLeft } from '@/components/icons'
import { Link } from 'react-router'

import { cn } from '@/lib/utils'

const BASE = 'grid size-8 shrink-0 place-items-center rounded text-muted-foreground hover:bg-muted'

/** Phones step back to 我的; desktop returns to the conversation. */
export function BackLink({ className, to }: { className?: string; to?: string }) {
  return (
    <>
      <Link to={to ?? "/me"} aria-label="返回" className={cn(BASE, 'md:hidden', className)}>
        <ArrowLeft className="size-4" />
      </Link>
      <Link to={to ?? "/"} aria-label="返回对话" className={cn(BASE, 'hidden md:grid', className)}>
        <ArrowLeft className="size-4" />
      </Link>
    </>
  )
}
