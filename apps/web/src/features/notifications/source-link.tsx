import type { NotificationSource } from '@cellar/shared'
import { Link } from 'react-router'

import { ArrowUpRight } from '@/components/icons'
import { cn } from '@/lib/utils'

/** Where the conversation behind a notice or an ask card lives. */
export function sourcePath(source: NotificationSource): string {
  return source.type === 'group' ? `/group/${encodeURIComponent(source.id)}` : `/dm/${encodeURIComponent(source.taskId)}`
}

/** The second way out of a notice: the chat it came from. Nothing when the reader can no longer open it. */
export function SourceLink({ source, className, onNavigate }: { source: NotificationSource | null | undefined; className?: string; onNavigate?: () => void }) {
  if (!source) return null
  return (
    <Link to={sourcePath(source)} onClick={onNavigate} className={cn('inline-flex min-h-8 items-center gap-0.5 px-1.5 text-[11px] text-info hover:underline', className)}>
      去原会话
      <ArrowUpRight className="size-3" />
    </Link>
  )
}
