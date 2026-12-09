import { useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router'

import { BackButton } from '@/components/page-header'
import { LinkStatus } from '@/components/network-status'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { AgentRail } from '@/features/agents/agent-rail'
import { PAGE_AREA, useFrameHeight } from '@/features/shell/frame'
import { useIsMobile } from '@/hooks/use-media'
import { cn } from '@/lib/utils'

import { useClaimable, useStarter } from './data'
import { StarterPicker } from './starter-page'

const TABS = [
  { to: '/pets', label: '我的', end: true },
  { to: '/pets/shop', label: '商店', end: false },
  { to: '/pets/mint', label: '设计', end: false },
  { to: '/pets/activities', label: '签到和活动', end: false },
  { to: '/pets/bounties', label: '悬赏', end: false },
]

const TITLES: { match: (path: string) => boolean; title: string }[] = [
  { match: (path) => path === '/pets/starter', title: '选一只噜噜' },
  { match: (path) => path === '/pets', title: '我的噜噜' },
  { match: (path) => path === '/pets/shop', title: '商店' },
  { match: (path) => path.startsWith('/pets/shop/'), title: '作品详情' },
  { match: (path) => path.startsWith('/pets/machines/'), title: '扭蛋机' },
  { match: (path) => path === '/pets/transfers', title: '交换' },
  { match: (path) => path === '/pets/mint', title: '设计' },
  { match: (path) => path.startsWith('/pets/mint/'), title: '设计单' },
  { match: (path) => path === '/pets/activities', title: '签到和活动' },
  { match: (path) => path === '/pets/bounties', title: '悬赏' },
  { match: (path) => path.startsWith('/pets/'), title: '噜噜详情' },
  { match: () => true, title: '噜噜' },
]

function tabClass(active: boolean): string {
  return cn(
    'relative shrink-0 border-b-2 px-2 pb-2.5 text-sm transition-colors sm:px-3',
    active ? 'border-foreground font-medium text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
  )
}

const STATIC_PATHS: Record<string, true> = {
  '/pets': true, '/pets/shop': true, '/pets/mint': true, '/pets/queue': true, '/pets/activities': true,
  '/pets/bounties': true, '/pets/transfers': true, '/pets/starter': true,
}

/** Subpages light up the section they belong to instead of leaving the bar dark. */
function ownerTab(path: string): string {
  if (path.startsWith('/pets/machines/') || path.startsWith('/pets/shop/')) return '/pets/shop'
  if (path.startsWith('/pets/mint/')) return '/pets/mint'
  if (path.startsWith('/pets/') && !STATIC_PATHS[path]) return '/pets'
  return path
}

export function PetsLayout() {
  const location = useLocation()
  const navigate = useNavigate()
  const mobile = useIsMobile()
  const height = useFrameHeight()
  const claimable = useClaimable()
  const starter = useStarter()
  const tabs = TABS
  const [starterDismissed, setStarterDismissed] = useState(false)
  const starterOpen = location.pathname === '/pets' && !starterDismissed && starter.data?.available === true
  const title = location.pathname === '/pets/starter' && starter.data?.available === false ? '换形象' : TITLES.find((one) => one.match(location.pathname))!.title
  const path = location.pathname
  const subpage = !['/pets', '/pets/shop', '/pets/mint', '/pets/activities', '/pets/bounties'].includes(path)

  return (
      <div className={cn('flex bg-background', height)}>
        {!mobile && (
          <aside className="w-64 shrink-0 border-r">
            <AgentRail />
          </aside>
        )}
        <div {...(mobile ? {} : PAGE_AREA)} className="relative flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-20 border-b bg-background/90 pt-[env(safe-area-inset-top)] backdrop-blur">
            <div className="flex h-12 items-center gap-2 px-3 md:px-6">
              <BackButton />
              <h1 className="min-w-0 flex-1 truncate text-base font-medium">{title}</h1>
              <LinkStatus />
            </div>
            {!subpage && <nav className="scroll-hint-x max-md:grid max-md:grid-cols-3 max-md:items-center px-2 md:flex md:px-4" aria-label="噜噜专区">
              {tabs.map((tab) => (
                <NavLink key={tab.to} to={tab.to} end={tab.end} replace className={({ isActive }) => cn(tabClass(isActive || ownerTab(location.pathname) === tab.to), 'max-md:justify-self-center')}>
                  {tab.label}
                  {tab.label === '签到和活动' && claimable > 0 && <span aria-label="有可领奖励" className="absolute top-1 -right-0.5 size-1.5 rounded-full bg-unread" />}
                </NavLink>
              ))}
            </nav>}
          </header>
          <main className="min-h-0 flex-1 overflow-y-auto">
            <Outlet />
          </main>
      <Dialog open={starterOpen} onOpenChange={(open) => !open && setStarterDismissed(true)}>
        <DialogContent className="max-h-[90dvh] max-w-3xl overflow-y-auto">
          <StarterPicker onPicked={(pet) => navigate(`/pets/${pet.id}`, { replace: true })} />
          <Button variant="ghost" size="sm" onClick={() => setStarterDismissed(true)}>
            先逛逛
          </Button>
        </DialogContent>
      </Dialog>
        </div>
      </div>
  )
}
