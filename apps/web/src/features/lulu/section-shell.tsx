import { useEffect, useRef, type ComponentType, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router'

import { ChevronRight } from '@/components/icons'
import { PageHeader } from '@/components/page-header'
import { RailShell } from '@/features/agents/rail-shell'
import { useIsMobile } from '@/hooks/use-media'
import { parentOf } from '@/lib/back'
import { cn } from '@/lib/utils'

export const ROW = 'flex min-h-12 items-center gap-3 px-3 text-sm'

export interface LinkRow {
  to: string
  label: string
  icon: ComponentType<{ className?: string }>
  /** What stands before the chevron, such as the current choice; it reads its own data. */
  trail?: ComponentType
  /** The page opens inside this same shell: beside the list it swaps in place instead of stacking a history entry. */
  inShell?: boolean
}

/** A row that is not a link, such as a switch; it draws its own row with `ROW`. */
export interface NodeRow {
  key: string
  node: ReactNode
}

export interface SectionGroup {
  title: string
  rows: (LinkRow | NodeRow)[]
}

/** One list of sections that opens its pages beside it on a wide screen and one by one on a phone. */
export interface SectionSpec {
  /** The address of the list itself. */
  home: string
  /** What the wide screen shows beside the list while `home` is open. */
  defaultPage: string
  title: string
  /** Where a keyboard reader's last row is kept for the way back. */
  lastKey: string
  head?: ReactNode
  groups: SectionGroup[]
  foot?: ReactNode
}

export function SectionList({ spec, active }: { spec: SectionSpec; active?: string }) {
  const { pathname } = useLocation()
  const mobile = useIsMobile()
  const rows = useRef(new Map<string, HTMLAnchorElement>())
  const lit = active ?? (!mobile && pathname === spec.home ? spec.defaultPage : undefined)
  // Back from a section, a reader who left from the keyboard lands on the row
  // they left. A tap or a click does not: on a phone the focus only paints a
  // ring nobody asked for. The return is used up once it has been made.
  useEffect(() => {
    const last = sessionStorage.getItem(spec.lastKey)
    if (!last) return
    rows.current.get(last)?.focus()
    sessionStorage.removeItem(spec.lastKey)
  }, [spec.lastKey])
  return (
    <div className="space-y-5">
      {spec.head}
      {spec.groups.map((group) => (
        <section key={group.title} className="space-y-1.5">
          <h2 className="px-1 text-xs text-muted-foreground">{group.title}</h2>
          <div className="divide-y overflow-hidden rounded-xl border bg-card">
            {group.rows.map((row) => {
              if ('node' in row) return <div key={row.key}>{row.node}</div>
              const { label, icon: Icon, to, inShell, trail: Trail } = row
              return (
                <Link
                  key={to}
                  to={to}
                  replace={!mobile && inShell === true}
                  ref={(node) => { if (node) rows.current.set(to, node) }}
                  onClick={(event) => { if (event.detail === 0) sessionStorage.setItem(spec.lastKey, to); else sessionStorage.removeItem(spec.lastKey) }}
                  className={cn(ROW, 'transition-colors hover:bg-muted', lit === to && 'bg-muted font-medium')}
                >
                  <Icon className="size-6 shrink-0" />
                  <span className="shrink-0">{label}</span>
                  <span className="ml-auto flex min-w-0 items-center gap-2">
                    {Trail && <Trail />}
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                  </span>
                </Link>
              )
            })}
          </div>
        </section>
      ))}
      {spec.foot}
    </div>
  )
}

export function SectionShell({ spec, title, active, children }: { spec: SectionSpec; title?: string; active?: string; children: ReactNode }) {
  const mobile = useIsMobile()
  const heading = useRef<HTMLHeadingElement>(null)
  const { pathname } = useLocation()
  useEffect(() => {
    if (title) heading.current?.focus()
  }, [title])
  // Beside the list, the section it already shows would not change anything on
  // screen if the step up landed on the list: that step skips over it.
  const up = pathname === spec.defaultPage ? (parentOf(spec.home) ?? undefined) : undefined
  return (
    <RailShell>
      {mobile ? (
        <div className="mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col">
          <PageHeader title={title ?? spec.title} titleRef={heading} />
          <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 pt-4 pb-8">{children}</div>
        </div>
      ) : (
        <div className="mx-auto flex h-full min-h-0 w-full max-w-3xl">
          <aside className="flex w-64 shrink-0 flex-col border-r">
            <PageHeader title={title ?? spec.title} titleRef={heading} {...(up ? { up } : {})} />
            <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-3 py-4"><SectionList spec={spec} {...(active ? { active } : {})} /></div>
          </aside>
          <main className="scrollbar-thin min-w-0 flex-1 overflow-y-auto px-6 py-5">{children}</main>
        </div>
      )}
    </RailShell>
  )
}
