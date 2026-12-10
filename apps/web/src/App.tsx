import { Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { Navigate, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router'

import { ErrorState } from '@/components/error-state'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Retryable, type Loader } from '@/lib/retryable'
import { LinkStatus } from '@/components/network-status'
import { StepEyes } from '@/components/step-eyes'
import { useMe } from '@/features/auth/session'
import { UserEvents } from '@/features/events/live'
import { BrowserNotifications } from '@/features/notifications/data'
import { AppShell, ContentLoading, Waiting } from '@/features/shell/app-shell'
import { useHeldLocation } from '@/features/shell/held-location'
import { SCREEN_ROOT } from '@/features/shell/screen'
import { classifyError, isApiError } from '@/lib/api'
import { persister, useCacheOwner } from '@/lib/query-cache'
import { pageRoutes, ROUTES, type AppRoute } from '@/routes'
import { ThemeProvider } from '@/lib/theme'
import { routePattern, track } from '@/lib/track'

// Route code is split: login only downloads the shell, other pages load on open.
export const LOADERS: Record<string, Loader> = {
  '/': () => import('@/features/agents/agent-page').then((m) => ({ default: m.AgentPage })),
  '/t/:taskId': () => import('@/pages/workspace').then((m) => ({ default: m.WorkspacePage })),
  '/pets': () => import('@/features/pets/pets-layout').then((m) => ({ default: m.PetsLayout })),
  '/pets/index': () => import('@/features/pets/my-pets-page').then((m) => ({ default: m.MyPetsPage })),
  '/files': () => import('@/features/files/files-page').then((m) => ({ default: m.FilesPage })),
  '/tasks': () => import('@/features/agents/tasks-page').then((m) => ({ default: m.TasksPage })),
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
  '/platform-icons': () => import('@/pages/platform-icons').then((m) => ({ default: m.PlatformIconsPage })),
  '/share/:token': () => import('@/features/share/share-page').then((m) => ({ default: m.SharePage })),
  '/projects/:projectId': () => import('@/features/projects/project-page').then((m) => ({ default: m.ProjectPage })),
  '/pages': () => import('@/features/pages/pages-page').then((m) => ({ default: m.PagesPage })),
  '/pages/:id': () => import('@/features/pages/page-detail-page').then((m) => ({ default: m.PageDetailPage })),
  '/pages/:id/compare': () => import('@/features/pages/page-compare-page').then((m) => ({ default: m.PageComparePage })),
  '/v/:token': () => import('@/features/pages/share-page').then((m) => ({ default: m.SharePage })),
  '/app/:appId': () => import('@/features/apps/app-shell').then((m) => ({ default: m.AppShellPage })),
  '/scheduled': () => import('@/features/scheduled/scheduled-page').then((m) => ({ default: m.ScheduledPage })),
  '/scheduled/new': () => import('@/features/scheduled/schedule-pages').then((m) => ({ default: m.ScheduleNewPage })),
  '/scheduled/:id': () => import('@/features/scheduled/schedule-pages').then((m) => ({ default: m.ScheduleEditPage })),
  '/me': () => import('@/features/me/me-page').then((m) => ({ default: m.MePage })),
  '/feedback': () => import('@/features/feedback/feedback-page').then((m) => ({ default: m.FeedbackPage })),
  '/pets/starter': () => import('@/features/pets/starter-page').then((m) => ({ default: m.StarterPage })),
  '/welcome': () => import('@/features/pets/starter-page').then((m) => ({ default: m.WelcomePage })),
  '/pets/:petId': () => import('@/features/pets/pet-detail-page').then((m) => ({ default: m.PetDetailPage })),
  '/pets/shop': () => import('@/features/pets/shop-page').then((m) => ({ default: m.ShopPage })),
  '/pets/machines/:id': () => import('@/features/pets/machine-page').then((m) => ({ default: m.MachinePage })),
  '/pets/transfers': () => import('@/features/pets/transfers-page').then((m) => ({ default: m.TransfersPage })),
  '/pets/shop/:itemId': () => import('@/features/pets/item-page').then((m) => ({ default: m.ItemPage })),
  '/pets/activities': () => import('@/features/pets/activities-page').then((m) => ({ default: m.ActivitiesPage })),
  '/pets/mint': () => import('@/features/pets/mint-page').then((m) => ({ default: m.MintPage })),
  '/pets/mint/:orderId': () => import('@/features/pets/order-page').then((m) => ({ default: m.OrderPage })),
  '/help': () => import('@/features/help/help-page').then((m) => ({ default: m.HelpPage })),
  '/help/:page': () => import('@/features/help/help-page').then((m) => ({ default: m.HelpPage })),
  '/admin/feedback': () => import('@/features/feedback/admin-page').then((m) => ({ default: m.FeedbackAdminPage })),
  '/admin/pets': () => import('@/features/pets/admin-pets-page').then((m) => ({ default: m.AdminPetsPage })),
  '/admin/cobuilds': () => import('@/features/cobuild/admin-cobuilds-page').then((m) => ({ default: m.AdminCobuildsPage })),
  '/admin/bounties': () => import('@/features/bounties/admin-list-page').then((m) => ({ default: m.AdminBountiesPage })),
  '/admin/bounties/:id': () => import('@/features/bounties/admin-detail-page').then((m) => ({ default: m.AdminBountyPage })),
  '/bounties': () => import('@/features/bounties/list-page').then((m) => ({ default: m.BountiesPage })),
  '/bounties/new': () => import('@/features/bounties/new-page').then((m) => ({ default: m.BountyNewPage })),
  '/bounties/:id': () => import('@/features/bounties/detail-page').then((m) => ({ default: m.BountyDetailPage })),
  '/bounties/:id/deliver': () => import('@/features/bounties/deliver-page').then((m) => ({ default: m.BountyDeliverPage })),
  '/bounties/:id/deliveries/:deliveryId': () => import('@/features/bounties/delivery-page').then((m) => ({ default: m.BountyDeliveryPage })),
  '/bounties/:id/dispute': () => import('@/features/bounties/dispute-page').then((m) => ({ default: m.BountyDisputePage })),
  '/cobuild': () => import('@/features/cobuild/lobby-page').then((m) => ({ default: m.CobuildLobbyPage })),
  '/cobuild/:id': () => import('@/features/cobuild/build-page').then((m) => ({ default: m.CobuildBuildPage })),
  '/cobuild/:id/new': () => import('@/features/cobuild/propose-page').then((m) => ({ default: m.CobuildProposePage })),
  '/cobuild/:id/cards/:cardId': () => import('@/features/cobuild/card-page').then((m) => ({ default: m.CobuildCardPage })),
  '/cobuild/:id/votes/:voteId': () => import('@/features/cobuild/vote-page').then((m) => ({ default: m.CobuildVotePage })),
  '/cobuild/:id/submissions/:submissionId': () => import('@/features/cobuild/submission-page').then((m) => ({ default: m.CobuildSubmissionPage })),
  '/contacts': () => import('@/features/friends/contacts-page').then((m) => ({ default: m.ContactsPage })),
  '/add/:userId': () => import('@/features/friends/add-friend-page').then((m) => ({ default: m.AddFriendPage })),
  '/dm/:taskId': () => import('@/features/friends/dm-page').then((m) => ({ default: m.DmPage })),
  '/group/:groupId/settings': () => import('@/features/groups/group-settings-page').then((m) => ({ default: m.GroupSettingsPage })),
  '/group/new': () => import('@/features/groups/create-group-page').then((m) => ({ default: m.CreateGroupPage })),
  '/group/:groupId': () => import('@/features/groups/group-page').then((m) => ({ default: m.GroupPage })),
  '/side/new': () => import('@/pages/workspace').then((m) => ({ default: m.WorkspacePage })),
  '/side/:taskId': () => import('@/pages/workspace').then((m) => ({ default: m.WorkspacePage })),
  '/login': () => import('@/features/auth/login-page').then((m) => ({ default: m.LoginPage })),
  '/login/forgot': () => import('@/features/auth/forgot-page').then((m) => ({ default: m.ForgotPage })),
  '/login/forgot/:token': () => import('@/features/auth/forgot-page').then((m) => ({ default: m.ForgotPage })),
  '/register': () => import('@/features/auth/register-page').then((m) => ({ default: m.RegisterPage })),
  '/memory': () => import('@/features/agents/agent-page').then((m) => ({ default: () => <m.AgentPage section="memory" /> })),
  '/settings': () => import('@/features/settings/settings-page').then((m) => ({ default: m.SettingsPage })),
  '/lulu': () => import('@/features/lulu/lulu-page').then((m) => ({ default: m.LuluPage })),
  '/lulu/persona': () => import('@/features/lulu/persona-page').then((m) => ({ default: m.LuluPersonaPage })),
  '/lulu/proactive': () => import('@/features/lulu/proactive-page').then((m) => ({ default: m.LuluProactivePage })),
  '/settings/profile': () => import('@/features/lulu/lulu-sections').then((m) => ({ default: m.LuluProfilePage })),
  '/settings/quota': () => import('@/features/lulu/lulu-sections').then((m) => ({ default: m.LuluQuotaPage })),
  '/settings/style': () => import('@/features/style/style-page').then((m) => ({ default: m.StylePage })),
  '/settings/notifications': () => import('@/features/settings/settings-page').then((m) => ({ default: m.SettingsNotificationsPage })),
  '/settings/display': () => import('@/features/settings/settings-page').then((m) => ({ default: m.SettingsDisplayPage })),
  '/settings/data': () => import('@/features/settings/settings-page').then((m) => ({ default: m.SettingsDataPage })),
  '/settings/models': () => import('@/features/lulu/lulu-sections').then((m) => ({ default: m.LuluModelsPage })),
  '/settings/display-rules': () => import('@/features/settings/display-rules-page').then((m) => ({ default: m.DisplayRules })),
  '/settings/wechat': () => import('@/features/connect/redirects').then((m) => ({ default: m.OldWechatPage })),
  '/settings/connectors': () => import('@/features/connect/redirects').then((m) => ({ default: m.OldConnectorsPage })),
  '/settings/connectors/install': () => import('@/features/connect/redirects').then((m) => ({ default: m.OldConnectorInstallPage })),
  '/settings/connectors/:id': () => import('@/features/connect/redirects').then((m) => ({ default: m.OldConnectorDetailPage })),
  '/settings/connect': () => import('@/features/connect/connect-page').then((m) => ({ default: m.ConnectPage })),
  '/settings/connect/wechat': () => import('@/features/connect/connect-page').then((m) => ({ default: m.ConnectWechatPage })),
  '/settings/connect/feishu': () => import('@/features/connect/channel-page').then((m) => ({ default: () => <m.ChannelPage channel="feishu" /> })),
  '/settings/connect/wecom': () => import('@/features/connect/channel-page').then((m) => ({ default: () => <m.ChannelPage channel="wecom" /> })),
  '/settings/connect/more': () => import('@/features/connect/more-page').then((m) => ({ default: m.ConnectMorePage })),
  '/settings/connect/add': () => import('@/features/connect/install-page').then((m) => ({ default: m.AddConnectPage })),
  '/settings/connect/catalog/:id': () => import('@/features/connect/platform-page').then((m) => ({ default: m.CatalogConnectPage })),
  '/settings/connect/catalog/:id/install': () => import('@/features/connect/install-page').then((m) => ({ default: m.CatalogInstallPage })),
  '/settings/connect/installed/:id': () => import('@/features/connect/platform-page').then((m) => ({ default: m.InstalledConnectPage })),
  '/settings/connect/install/:source/*': () => import('@/features/connect/install-page').then((m) => ({ default: m.MarketInstallPage })),
  '/settings/connect/oauth': () => import('@/features/connect/oauth-page').then((m) => ({ default: m.ConnectOauthPage })),
  '/settings/connect/:source/*': () => import('@/features/connect/platform-page').then((m) => ({ default: m.MarketConnectPage })),
  '/messages': () => import('@/features/notifications/messages-page').then((m) => ({ default: m.MessagesPage })),
  '/notifications': () => import('@/features/notifications/notifications-page').then((m) => ({ default: m.NotificationsPage })),
  '/shared/:token': () => import('@/features/share/share-page').then((m) => ({ default: m.SharePage })),
  '/group/face': () => import('@/features/groups/face-page').then((m) => ({ default: m.FacePage })),
  '/pets/queue': async () => ({ default: () => <Navigate to="/admin?tab=queue" replace /> }),
}

/** A page outside the sign-in has the whole screen to itself, so it waits on the whole screen. */
function page(path: string): ReactNode {
  const load = LOADERS[path]
  return load ? <Retryable load={load} fallback={<Splash />} /> : null
}

/** A page inside the shell waits in the content area; the frame around it stays. */
function inner(path: string): ReactNode {
  const load = LOADERS[path]
  return load ? <Retryable load={load} fallback={<ContentLoading />} /> : null
}

/** The code an address needs before it can paint; the pets pages sit inside their own layout. */
function codeFor(pathname: string): Loader[] {
  const route = routePattern(pathname)
  const keys = route === '/pets' ? ['/pets', '/pets/index'] : route.startsWith('/pets/') ? ['/pets', route] : [route]
  return keys.flatMap((key) => LOADERS[key] ?? [])
}

/** The two tabs people hop between: whichever one they opened on, the other is ready. Pets and "me" load when someone goes there, so the first screen stays light. A loader that already ran costs nothing, so opening on / fetches only messages. */
const WARM: Loader[] = [LOADERS['/']!, LOADERS['/messages']!]

function Splash() {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 4000)
    return () => clearTimeout(timer)
  }, [])
  return (
    <div className="grid h-dvh place-items-center">
      <div className="flex flex-col items-center gap-3">
        <StepEyes blink label="加载中" className="text-foreground/70" />
        {slow && <p className="animate-in text-xs text-muted-foreground fade-in">服务响应有点慢，再等一会儿</p>}
      </div>
    </div>
  )
}

/**
 * The page-kind share link is public, the task link needs a session first;
 * both wait behind the same eyes.
 */
function ShareGate({ children, publicPage }: { children: ReactNode; publicPage: boolean }) {
  const me = useMe()
  const location = useLocation()
  if (!publicPage && !me.data) {
    if (me.isPending) return <Splash />
    return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />
  }
  return <Suspense fallback={<Splash />}>{children}</Suspense>
}

/**
 * The one gate every signed-in page sits behind. It is a layout, mounted once:
 * a page switch keeps the session check, the event stream and the shell.
 */
export function RequireAuth({ children }: { children: ReactNode }) {
  const me = useMe()
  const location = useLocation()
  // The hint is synchronous; the restore it names fills the data a moment later.
  const hinted = persister.snapshotOwner() !== null
  const owner = useCacheOwner()
  const offline = typeof navigator !== 'undefined' && !navigator.onLine
  const shell = () => (
    <div {...SCREEN_ROOT} className="flex h-dvh flex-col [&_.h-dvh]:h-full">
      <LinkStatus place="float" />
      <div className="min-h-0 flex-1">
        <Suspense fallback={<Splash />}><UserEvents key={owner ?? persister.snapshotOwner() ?? 'anon'}>
          <BrowserNotifications />
          {children}
        </UserEvents></Suspense>
      </div>
    </div>
  )
  // Only the three routes whose data a snapshot can paint open before `/me`;
  // every other route needs the account first (dm/group/pets would otherwise
  // read and write with the previous account's identity).
  const optimistic = location.pathname === '/' || /^\/(?:t|side)\/[^/]+$/.test(location.pathname)
  const cached = hinted && optimistic
  // Known offline: open the page at once instead of sitting on the splash
  // while the session query runs out its retries.
  if (offline && !me.data) return shell()
  if (cached && me.isPending) return shell()
  if (me.isPending) return <Splash />
  // Errors come before the empty state: a cookie conflict would otherwise sit
  // on the splash forever and never offer the way back.
  if (me.isError && !isApiError(me.error, 'unauthorized')) {
    const kind = classifyError(me.error)
    // A dead link or a broken server must not take the whole shell away: keep
    // the tabs and let each block say what it could not load.
    if (kind === 'transport' || kind === 'server') return shell()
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
  return shell()
}

/** Admin pages open only once the session says admin; an unverified session never shows them. */
export function RequireAdmin({ children }: { children: ReactNode }) {
  const me = useMe()
  const location = useLocation()
  if (me.data?.role === 'admin') return children
  if (me.data) {
    return (
      <div className="grid h-dvh place-items-center p-6">
        <ErrorState copy={{ code: 'forbidden', title: '没有权限', hint: '管理后台只对管理员开放。', detail: undefined }} />
      </div>
    )
  }
  // No answer about the session: the gate above already says the network is
  // down and offers the retry, so this adds no second error under it.
  if (me.isError) return null
  if (me.isPending) return typeof navigator !== 'undefined' && !navigator.onLine ? null : <Splash />
  return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />
}

const SHARE: Record<string, boolean> = { '/share/:token': false, '/shared/:token': false, '/v/:token': true }

export function PushOpen(): null {
  const navigate = useNavigate()
  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      const data = event.data as { type?: unknown; url?: unknown } | null
      if (data?.type !== 'push-open' || typeof data.url !== 'string') return
      try {
        const url = new URL(data.url, window.location.origin)
        if (url.origin === window.location.origin) void navigate(url.pathname + url.search)
      } catch {
        void navigate('/notifications')
      }
    }
    navigator.serviceWorker?.addEventListener('message', onMessage)
    return () => navigator.serviceWorker?.removeEventListener('message', onMessage)
  }, [navigate])
  return null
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
  const routes = pageRoutes(import.meta.env.DEV)
  const signedIn = routes.filter((route) => route.auth && !(route.path in SHARE))
  const { location, waiting } = useHeldLocation(codeFor)
  return (
    <ThemeProvider>
      <TooltipProvider delayDuration={300}>
        <Suspense fallback={<Splash />}>
          <TrackRoute />
      <PushOpen />
      <Routes location={location}>
        {routes
          .filter((route) => !route.auth || route.path in SHARE)
          .map((route) => (
            <Route
              key={route.path}
              path={route.path}
              element={route.path in SHARE ? <ShareGate publicPage={SHARE[route.path]!}>{page(route.path)}</ShareGate> : page(route.path)}
            />
          ))}
        <Route
          element={
            <RequireAuth>
              <AppShell warm={WARM} />
            </RequireAuth>
          }
        >
          {signedIn
            .filter((route) => !route.admin)
            .map((route) => (
              <Route key={route.path} path={route.path} element={inner(route.path)} />
            ))}
          <Route
            element={
              <RequireAdmin>
                <Outlet />
              </RequireAdmin>
            }
          >
            {signedIn
              .filter((route) => route.admin)
              .map((route) => (
                <Route key={route.path} path={route.path} element={inner(route.path)} />
              ))}
          </Route>
          <Route path="/pets" element={inner('/pets')}>
            <Route index element={inner('/pets/index')} />
            {ROUTES.filter((route) => route.path.startsWith('/pets/')).map((route) => (
              <Route key={route.path} path={route.path.slice('/pets/'.length)} element={inner(route.path)} />
            ))}
          </Route>
          <Route path="/" element={inner('/')} />
        </Route>

        <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        {waiting && <Waiting />}
        <Toaster position="top-center" offset={{ top: 100 }} mobileOffset={{ top: 100 }} />
      </Suspense>
      </TooltipProvider>
    </ThemeProvider>
  )
}
