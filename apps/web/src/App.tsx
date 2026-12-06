import { Suspense, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router'

import { Mark } from '@/components/brand'
import { ErrorState } from '@/components/error-state'
import { OfflineNotice } from '@/components/offline-notice'
import { Retryable } from '@/components/lazy-route'
import { PageLoading, StepEyes } from '@/components/step-eyes'
import { ForgotPage } from '@/features/auth/forgot-page'
import { LoginPage } from '@/features/auth/login-page'
import { RegisterPage } from '@/features/auth/register-page'
import { useMe } from '@/features/auth/session'
import { UserEvents } from '@/features/events/live'
import { isApiError } from '@/lib/api'
import { pageRoutes, ROUTES, type AppRoute } from '@/routes'
import { routePattern, track } from '@/lib/track'

type Loader = () => Promise<{ default: ComponentType<any> }>

// Route code is split: login only downloads the shell, other pages load on open.
export const LOADERS: Record<string, Loader> = {
  '/': () => import('@/features/agents/agent-page').then((m) => ({ default: m.AgentPage })),
  '/t/:taskId': () => import('@/pages/workspace').then((m) => ({ default: m.WorkspacePage })),
  '/pets': () => import('@/features/pets/pets-layout').then((m) => ({ default: m.PetsLayout })),
  '/pets/index': () => import('@/features/pets/my-pets-page').then((m) => ({ default: m.MyPetsPage })),
  '/tasks': () => import('@/features/tasks/tasks-page').then((m) => ({ default: m.TasksPage })),
  '/projects': () => import('@/features/projects/projects-page').then((m) => ({ default: m.ProjectsPage })),
  '/admin': () => import('@/features/admin/admin-page').then((m) => ({ default: m.AdminPage })),
  '/admin/analytics': () => import('@/features/admin/admin-page').then((m) => ({ default: m.AdminPage })),
  '/admin/analytics/funnel': () => import('@/features/admin/admin-page').then((m) => ({ default: m.AdminPage })),
  '/admin/analytics/features': () => import('@/features/admin/admin-page').then((m) => ({ default: m.AdminPage })),
  '/admin/analytics/timeline': () => import('@/features/admin/admin-page').then((m) => ({ default: m.AdminPage })),
  '/admin/analytics/experiments': () => import('@/features/admin/admin-page').then((m) => ({ default: m.AdminPage })),
  '/admin/analytics/experiments/:key': () => import('@/features/admin/admin-page').then((m) => ({ default: m.AdminPage })),
  '/icon-sheet': () => import('@/pages/icon-sheet').then((m) => ({ default: m.IconSheet })),
  '/_lab': () => import('@/features/agents/lab-page').then((m) => ({ default: m.LabPage })),
  '/share/:token': () => import('@/features/share/share-page').then((m) => ({ default: m.SharePage })),
  '/projects/:projectId': () => import('@/features/projects/project-page').then((m) => ({ default: m.ProjectPage })),
  '/pages': () => import('@/features/pages/pages-page').then((m) => ({ default: m.PagesPage })),
  '/pages/:id': () => import('@/features/pages/page-detail-page').then((m) => ({ default: m.PageDetailPage })),
  '/v/:token': () => import('@/features/pages/share-page').then((m) => ({ default: m.SharePage })),
  '/scheduled': () => import('@/features/scheduled/scheduled-page').then((m) => ({ default: m.ScheduledPage })),
  '/scheduled/new': () => import('@/features/scheduled/schedule-pages').then((m) => ({ default: m.ScheduleNewPage })),
  '/scheduled/:id': () => import('@/features/scheduled/schedule-pages').then((m) => ({ default: m.ScheduleEditPage })),
  '/me': () => import('@/features/me/me-page').then((m) => ({ default: m.MePage })),
  '/pets/starter': () => import('@/features/pets/starter-page').then((m) => ({ default: m.StarterPage })),
  '/welcome': () => import('@/features/pets/starter-page').then((m) => ({ default: m.WelcomePage })),
  '/pets/:petId': () => import('@/features/pets/pet-detail-page').then((m) => ({ default: m.PetDetailPage })),
  '/pets/shop': () => import('@/features/pets/shop-page').then((m) => ({ default: m.ShopPage })),
  '/pets/machines/:id': () => import('@/features/pets/machine-page').then((m) => ({ default: m.MachinePage })),
  '/pets/transfers': () => import('@/features/pets/transfers-page').then((m) => ({ default: m.TransfersPage })),
  '/pets/shop/:itemId': () => import('@/features/pets/item-page').then((m) => ({ default: m.ItemPage })),
  '/pets/activities': () => import('@/features/pets/activities-page').then((m) => ({ default: m.ActivitiesPage })),
  '/pets/bounties': () => import('@/features/pets/bounties-page').then((m) => ({ default: m.BountiesPage })),
  '/pets/mint': () => import('@/features/pets/mint-page').then((m) => ({ default: m.MintPage })),
  '/pets/mint/:orderId': () => import('@/features/pets/order-page').then((m) => ({ default: m.OrderPage })),
  '/help': () => import('@/features/help/help-page').then((m) => ({ default: m.HelpPage })),
  '/help/:page': () => import('@/features/help/help-page').then((m) => ({ default: m.HelpPage })),
  '/admin/pets': () => import('@/features/pets/admin-pets-page').then((m) => ({ default: m.AdminPetsPage })),
  '/admin/cobuilds': () => import('@/features/cobuild/admin-cobuilds-page').then((m) => ({ default: m.AdminCobuildsPage })),
  '/contacts': () => import('@/features/friends/contacts-page').then((m) => ({ default: m.ContactsPage })),
  '/add/:userId': () => import('@/features/friends/add-friend-page').then((m) => ({ default: m.AddFriendPage })),
  '/dm/:taskId': () => import('@/features/friends/dm-page').then((m) => ({ default: m.DmPage })),
  '/group/:groupId/settings': () => import('@/features/groups/group-settings-page').then((m) => ({ default: m.GroupSettingsPage })),
  '/group/:groupId': () => import('@/features/groups/group-page').then((m) => ({ default: m.GroupPage })),
  '/side/new': () => import('@/pages/workspace').then((m) => ({ default: m.WorkspacePage })),
  '/side/:taskId': () => import('@/pages/workspace').then((m) => ({ default: m.WorkspacePage })),
  '/login': async () => ({ default: LoginPage }),
  '/login/forgot': async () => ({ default: ForgotPage }),
  '/login/forgot/:token': async () => ({ default: ForgotPage }),
  '/register': async () => ({ default: RegisterPage }),
  '/memory': () => import('@/features/agents/agent-page').then((m) => ({ default: () => <m.AgentPage section="memory" /> })),
  '/settings': () => import('@/features/settings/settings-page').then((m) => ({ default: m.SettingsPage })),
  '/settings/lulu': () => import('@/features/agents/agent-page').then((m) => ({ default: () => <m.AgentPage section="settings" /> })),
  '/settings/profile': () => import('@/features/settings/settings-page').then((m) => ({ default: m.SettingsProfilePage })),
  '/settings/quota': () => import('@/features/settings/settings-page').then((m) => ({ default: m.SettingsQuotaPage })),
  '/settings/notifications': () => import('@/features/settings/settings-page').then((m) => ({ default: m.SettingsNotificationsPage })),
  '/settings/display': () => import('@/features/settings/settings-page').then((m) => ({ default: m.SettingsDisplayPage })),
  '/settings/data': () => import('@/features/settings/settings-page').then((m) => ({ default: m.SettingsDataPage })),
  '/settings/models': () => import('@/features/settings/settings-page').then((m) => ({ default: m.SettingsModelsPage })),
  '/settings/wechat': () => import('@/features/settings/settings-page').then((m) => ({ default: m.SettingsWechatPage })),
  '/settings/connectors': () => import('@/features/settings/settings-page').then((m) => ({ default: m.SettingsConnectorsPage })),
  '/settings/connectors/install': () => import('@/features/settings/connector-pages').then((m) => ({ default: m.ConnectorInstallPage })),
  '/settings/connectors/:id': () => import('@/features/settings/connector-pages').then((m) => ({ default: m.ConnectorDetailPage })),
  '/messages': () => import('@/features/notifications/messages-page').then((m) => ({ default: m.MessagesPage })),
  '/notifications': () => import('@/features/notifications/notifications-page').then((m) => ({ default: m.NotificationsPage })),
  '/sides': () => import('@/features/agents/sides-page').then((m) => ({ default: m.SidesPage })),
  '/shared/:token': () => import('@/features/share/share-page').then((m) => ({ default: m.SharePage })),
  '/group/face': () => import('@/features/groups/face-page').then((m) => ({ default: m.FacePage })),
  '/pets/queue': async () => ({ default: () => <Navigate to="/admin?tab=queue" replace /> }),
}

function page(path: string): ReactNode {
  const load = LOADERS[path]
  return load ? <Retryable load={load} fallback={<Splash />} /> : null
}

function Splash() {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 4000)
    return () => clearTimeout(timer)
  }, [])
  return (
    <div className="grid h-dvh place-items-center">
      <div className="flex flex-col items-center gap-3">
        <div className="flex items-center gap-3 text-sm text-muted-foreground">
          <Mark />
          <StepEyes blink label="加载中" className="text-foreground/70" />
        </div>
        {slow && <p className="animate-in text-xs text-muted-foreground fade-in">服务响应有点慢，再等一会儿</p>}
      </div>
    </div>
  )
}

/** Share links keep the header and blink the eyes while the session or the page loads. */
function ShareSplash() {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b bg-card px-3">
        <Mark />
        <span className="h-3 w-16 animate-pulse rounded bg-muted" />
      </header>
      <PageLoading className="flex-1" />
    </div>
  )
}

/**
 * Share links show their shell at once: the page-kind link is public, the task
 * link needs a session first, so both wait behind the same visible eyes.
 */
function ShareGate({ children, publicPage }: { children: ReactNode; publicPage: boolean }) {
  const me = useMe()
  const location = useLocation()
  if (!publicPage && !me.data) {
    if (me.isPending) return <ShareSplash />
    return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />
  }
  return <Suspense fallback={<ShareSplash />}>{children}</Suspense>
}

export function RequireAuth({ children, admin }: { children: ReactNode; admin?: boolean }) {
  const me = useMe()
  const location = useLocation()
  const offline = typeof navigator !== 'undefined' && !navigator.onLine
  const shell = (retry?: () => void) => (
    <>
      <div className="fixed inset-x-0 top-12 z-50">
        <OfflineNotice onRetry={() => (retry ? retry() : void me.refetch())} />
      </div>
      <Suspense fallback={<Splash />}>{children}</Suspense>
    </>
  )
  // Known offline: open the page at once instead of sitting on the splash
  // while the session query runs out its retries.
  if (offline && !me.data && !admin) return shell()
  if (me.isPending) return <Splash />
  // Errors come before the empty state: a cookie conflict would otherwise sit
  // on the splash forever and never offer the way back.
  if (me.isError && !isApiError(me.error, 'unauthorized')) {
    const transport = isApiError(me.error, 'network') || isApiError(me.error, 'api_down') || isApiError(me.error, 'timeout')
    // A dead link must not take the whole shell away: keep the tabs and let
    // each block say what it could not load.
    if (transport && !admin) return shell()
    return (
      <div className="grid h-dvh place-items-center gap-3 p-6">
        <ErrorState error={me.error} onRetry={() => void me.refetch()} />
        {isApiError(me.error, 'cookie_conflict') && (
          <a className="text-sm underline" href="/login">清理并重新登录</a>
        )}
      </div>
    )
  }
  if (!me.data) {
    return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />
  }
  if (admin && me.data.role !== 'admin') {
    return (
      <div className="grid h-dvh place-items-center p-6">
        <ErrorState copy={{ code: 'forbidden', title: '没有权限', hint: '管理后台只对管理员开放。', detail: undefined }} />
      </div>
    )
  }
  return (
    <Suspense fallback={<Splash />}>
      <UserEvents>{children}</UserEvents>
    </Suspense>
  )
}


function guarded(route: AppRoute, element: ReactNode): ReactNode {
  if (route.path === '/share/:token') return <ShareGate publicPage={false}>{element}</ShareGate>
  if (route.path === '/shared/:token') return <ShareGate publicPage={false}>{element}</ShareGate>
  if (route.path === '/v/:token') return <ShareGate publicPage>{element}</ShareGate>
  return route.auth ? <RequireAuth admin={route.admin}>{element}</RequireAuth> : element
}

function TrackRoute() {
  const location = useLocation()
  const last = useRef({ key: location.key, at: performance.now() })
  if (last.current.key !== location.key) last.current = { key: location.key, at: performance.now() }
  useEffect(() => {
    const route = routePattern(location.pathname)
    track('page.view', { route }, route)
    track('page.openMs', { route, ms: Math.round(performance.now() - last.current.at) }, route)
  }, [location.key, location.pathname])
  useEffect(() => {
    const onClick = (event: MouseEvent): void => {
      const target = event.target instanceof Element ? event.target.closest('[data-track]') : null
      const name = target?.getAttribute('data-track')
      if (name) track('ui.click', { target: name, where: routePattern(location.pathname) })
    }
    document.addEventListener('click', onClick, true)
    return () => document.removeEventListener('click', onClick, true)
  }, [location.pathname])
  return null
}

export function App() {
  return (
    <Suspense fallback={<Splash />}>
      <TrackRoute />
      <Routes>
        {pageRoutes(import.meta.env.DEV).map((route) => (
          <Route key={route.path} path={route.path} element={guarded(route, page(route.path))} />
        ))}
        <Route path="/pets" element={guarded(ROUTES.find((route) => route.path === '/pets')!, page('/pets'))}>
          <Route index element={page('/pets/index')} />
          {ROUTES.filter((route) => route.path.startsWith('/pets/')).map((route) => (
            <Route key={route.path} path={route.path.slice('/pets/'.length)} element={page(route.path)} />
          ))}
        </Route>
        <Route path="/" element={guarded(ROUTES.find((route) => route.path === '/')!, page('/'))} />

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  )
}
