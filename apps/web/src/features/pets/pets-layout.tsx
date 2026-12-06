import { Menu, Paw } from '@/components/icons'
import { useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router'

import { BackLink } from '@/components/back-link'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { AgentRail } from '@/features/agents/agent-rail'
import { MobileTabs } from '@/features/agents/shell'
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
  { match: (path) => path === '/pets/starter', title: '选一只猫' },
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
  const [drawer, setDrawer] = useState(false)
  const claimable = useClaimable()
  const starter = useStarter()
  const tabs = TABS
  const [starterDismissed, setStarterDismissed] = useState(false)
  const starterOpen = location.pathname === '/pets' && !starterDismissed && starter.data?.available === true
  const title = TITLES.find((one) => one.match(location.pathname))!.title

  return (
      <div className="flex h-dvh bg-background">
        {!mobile && (
          <aside className="w-64 shrink-0 border-r">
            <AgentRail />
          </aside>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-20 border-b bg-background/90 backdrop-blur">
            <div className="flex h-12 items-center gap-2 px-3 md:px-6">
              <Sheet open={drawer} onOpenChange={setDrawer}>
                <SheetTrigger asChild>
                  <Button variant="ghost" size="icon" className="size-8 md:hidden" aria-label="打开菜单">
                    <Menu />
                  </Button>
                </SheetTrigger>
                <SheetContent side="left" className="w-72 p-0">
                  <SheetTitle className="sr-only">噜噜导航</SheetTitle>
                  <AgentRail onPick={() => setDrawer(false)} />
                </SheetContent>
              </Sheet>
              <BackLink />
              <h1 className="min-w-0 flex-1 truncate text-base font-medium">{title}</h1>
            </div>
            <nav className="scroll-hint-x flex px-2 md:px-4" aria-label="噜噜专区">
              {tabs.map((tab) => (
                <NavLink key={tab.to} to={tab.to} end={tab.end} className={({ isActive }) => tabClass(isActive || ownerTab(location.pathname) === tab.to)}>
                  {tab.label}
                  {tab.label === '签到和活动' && claimable > 0 && <span aria-label="有可领奖励" className="absolute top-1 -right-0.5 size-1.5 rounded-full bg-unread" />}
                </NavLink>
              ))}
              <div className="min-w-2 flex-1" />
              <NavLink to="/pets/starter" className={({ isActive }) => cn(tabClass(isActive || ownerTab(location.pathname) === '/pets/starter'), 'inline-flex items-center gap-1')} end>
                <Paw className="size-3.5" /> {starter.data?.picked ? '换形象' : '选猫'}
              </NavLink>
            </nav>
          </header>
          <main className="min-h-0 flex-1 overflow-y-auto">
            <Outlet />
          </main>
          <MobileTabs active="me" className="md:hidden" />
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
