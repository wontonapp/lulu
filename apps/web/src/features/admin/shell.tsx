import { ChartBar, MessagesSquare, Package, Clock, ListChecks, ListVideo, Paw, Server, Users } from '@/components/icons'
import { useEffect, useRef } from 'react'

import { Wordmark } from '@/components/brand'
import { BackButton } from '@/components/page-header'
import { LinkStatus } from '@/components/network-status'
import { cn } from '@/lib/utils'

const SECTIONS = [
  { value: 'overview', label: '整机', icon: Server },
  { value: 'analytics', label: '分析', icon: ChartBar },
  { value: 'sandboxes', label: '沙箱', icon: Package },
  { value: 'users', label: '用户与配额', icon: Users },
  { value: 'tasks', label: '全部对话', icon: ListChecks },
  { value: 'queue', label: '设计队列', icon: ListVideo },
  { value: 'schedules', label: '定时', icon: Clock },
  { value: 'pets', label: '噜噜', icon: Paw },
  { value: 'feedback', label: '反馈', icon: MessagesSquare },
]

/** Route for one admin section. */
export function adminPath(value: string): string {
  if (value === 'pets') return '/admin/pets'
  if (value === 'analytics') return '/admin/analytics'
  if (value === 'feedback') return '/admin/feedback'
  if (value === 'overview') return '/admin'
  return `/admin?tab=${value}`
}

/** One header and section bar for the admin area. */
export function AdminShell({ section, onSection, children }: { section: string; onSection: (value: string) => void; children: React.ReactNode }) {
  const active = useRef<HTMLButtonElement>(null)
  // On phones the bar scrolls sideways; the open section must not sit off-screen.
  useEffect(() => {
    active.current?.scrollIntoView({ inline: 'center', block: 'nearest' })
  }, [section])
  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-10 border-b bg-background/85 backdrop-blur">
        <div className="mx-auto flex h-12 max-w-6xl items-center gap-3 px-4">
          <BackButton />
          <Wordmark live />
          <span className="text-sm text-muted-foreground">管理后台</span>
          <LinkStatus className="ml-auto" />
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 pt-4 pb-6">
        <nav className="scroll-hint-x -mx-4 mb-5 flex border-b px-2 text-sm sm:mx-0 sm:px-0" aria-label="后台分区">
          {SECTIONS.map(({ value, label, icon: Icon }) => (
            <button
              key={value}
              ref={section === value ? active : undefined}
              type="button"
              className={cn(
                'inline-flex shrink-0 items-center gap-1.5 border-b-2 px-2.5 pb-2.5 whitespace-nowrap transition-colors',
                section === value ? 'border-foreground font-medium text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
              )}
              onClick={() => onSection(value)}
            >
              <Icon className="size-3.5" /> {label}
            </button>
          ))}
        </nav>
        {children}
      </main>
    </div>
  )
}
