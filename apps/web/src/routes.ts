/**
 * Every page path in one place. App.tsx only maps these to elements; the help
 * contract test reads the list to check that every page has a help entry and
 * that every link in the help docs opens a real page.
 */
export interface AppRoute {
  path: string
  /**
   * The page one level up, in the route's own params. The back control lands
   * here when the tab has no earlier page of ours; pages without one are the
   * tab roots and the pages outside the sign-in.
   */
  parent?: string
  /** Redirects to login when nobody is signed in. */
  auth?: boolean
  /** Admins only. */
  admin?: boolean
}

export const ROUTES: AppRoute[] = [
  { path: '/login' },
  { path: '/login/forgot' },
  { path: '/login/forgot/:token' },
  { path: '/register' },
  { path: '/help', parent: '/me' },
  { path: '/help/:page', parent: '/help' },
  { path: '/contacts', parent: '/messages', auth: true },
  { path: '/add/:userId', parent: '/contacts', auth: true },
  { path: '/dm/:taskId', parent: '/messages', auth: true },
  { path: '/group/face', parent: '/contacts', auth: true },
  { path: '/group/new', parent: '/messages', auth: true },
  { path: '/group/:groupId/settings', parent: '/group/:groupId', auth: true },
  { path: '/group/:groupId', parent: '/messages', auth: true },
  { path: '/share/:token', parent: '/messages', auth: true },
  { path: '/shared/:token', parent: '/messages', auth: true },
  { path: '/scheduled', parent: '/lulu', auth: true },
  { path: '/scheduled/new', parent: '/scheduled', auth: true },
  { path: '/scheduled/:id', parent: '/scheduled', auth: true },
  { path: '/files', parent: '/me', auth: true },
  { path: '/tasks', parent: '/messages', auth: true },
  { path: '/projects', parent: '/me', auth: true },
  { path: '/side/new', parent: '/tasks', auth: true },
  { path: '/side/:taskId', parent: '/tasks', auth: true },
  { path: '/memory', parent: '/lulu', auth: true },
  { path: '/settings', parent: '/me', auth: true },
  { path: '/settings/profile', parent: '/lulu', auth: true },
  { path: '/settings/quota', parent: '/lulu', auth: true },
  { path: '/settings/style', parent: '/lulu', auth: true },
  { path: '/settings/notifications', parent: '/settings', auth: true },
  { path: '/settings/display', parent: '/settings', auth: true },
  { path: '/settings/data', parent: '/settings', auth: true },
  { path: '/settings/models', parent: '/lulu', auth: true },
  { path: '/settings/display-rules', parent: '/lulu', auth: true },
  { path: '/settings/wechat', auth: true },
  { path: '/settings/connectors', auth: true },
  { path: '/settings/connectors/install', auth: true },
  { path: '/settings/connectors/:id', auth: true },
  { path: '/settings/connect', parent: '/lulu', auth: true },
  { path: '/settings/connect/wechat', parent: '/lulu', auth: true },
  { path: '/settings/connect/feishu', parent: '/lulu', auth: true },
  { path: '/settings/connect/wecom', parent: '/lulu', auth: true },
  { path: '/settings/connect/more', parent: '/lulu', auth: true },
  { path: '/settings/connect/add', parent: '/settings/connect/more', auth: true },
  { path: '/settings/connect/catalog/:id', parent: '/settings/connect', auth: true },
  { path: '/settings/connect/catalog/:id/install', parent: '/settings/connect/catalog/:id', auth: true },
  { path: '/settings/connect/installed/:id', parent: '/settings/connect', auth: true },
  { path: '/settings/connect/:source/*', parent: '/settings/connect/more', auth: true },
  { path: '/settings/connect/install/:source/*', parent: '/settings/connect/more', auth: true },
  { path: '/settings/connect/oauth', parent: '/settings/connect', auth: true },
  { path: '/lulu', parent: '/me', auth: true },
  { path: '/lulu/persona', parent: '/lulu', auth: true },
  { path: '/lulu/proactive', parent: '/lulu', auth: true },
  { path: '/me', auth: true },
  { path: '/feedback', parent: '/me', auth: true },
  { path: '/messages', auth: true },
  { path: '/notifications', parent: '/messages', auth: true },
  { path: '/_lab' },
  { path: '/platform-icons', auth: true },
  { path: '/pages', parent: '/me', auth: true },
  { path: '/pages/:id', parent: '/pages', auth: true },
  { path: '/pages/:id/compare', parent: '/pages/:id', auth: true },
  { path: '/app/:appId', parent: '/me', auth: true },
  { path: '/v/:token', parent: '/messages', auth: true },
  { path: '/admin', parent: '/me', auth: true, admin: true },
  { path: '/admin/analytics', parent: '/admin', auth: true, admin: true },
  { path: '/admin/analytics/funnel', parent: '/admin/analytics', auth: true, admin: true },
  { path: '/admin/analytics/features', parent: '/admin/analytics', auth: true, admin: true },
  { path: '/admin/analytics/timeline', parent: '/admin/analytics', auth: true, admin: true },
  { path: '/admin/analytics/experiments', parent: '/admin/analytics', auth: true, admin: true },
  { path: '/admin/analytics/experiments/:key', parent: '/admin/analytics/experiments', auth: true, admin: true },
  { path: '/admin/pets', parent: '/me', auth: true, admin: true },
  { path: '/admin/feedback', parent: '/admin', auth: true, admin: true },
  { path: '/admin/cobuilds', parent: '/me', auth: true, admin: true },
  { path: '/admin/bounties', parent: '/me', auth: true, admin: true },
  { path: '/admin/bounties/:id', parent: '/admin/bounties', auth: true, admin: true },
  { path: '/bounties', parent: '/me', auth: true },
  { path: '/bounties/new', parent: '/bounties', auth: true },
  { path: '/bounties/:id', parent: '/bounties', auth: true },
  { path: '/bounties/:id/deliver', parent: '/bounties/:id', auth: true },
  { path: '/bounties/:id/deliveries/:deliveryId', parent: '/bounties/:id', auth: true },
  { path: '/bounties/:id/dispute', parent: '/bounties/:id', auth: true },
  { path: '/pets', parent: '/lulu', auth: true },
  { path: '/cobuild', parent: '/me', auth: true },
  { path: '/cobuild/:id', parent: '/cobuild', auth: true },
  { path: '/cobuild/:id/new', parent: '/cobuild/:id', auth: true },
  { path: '/cobuild/:id/cards/:cardId', parent: '/cobuild/:id', auth: true },
  { path: '/cobuild/:id/votes/:voteId', parent: '/cobuild/:id', auth: true },
  { path: '/cobuild/:id/submissions/:submissionId', parent: '/cobuild/:id', auth: true },
  { path: '/welcome', auth: true },
  { path: '/pets/starter', parent: '/lulu', auth: true },
  { path: '/pets/shop', parent: '/pets', auth: true },
  { path: '/pets/shop/:itemId', parent: '/pets/shop', auth: true },
  { path: '/pets/machines/:id', parent: '/pets/shop', auth: true },
  { path: '/pets/transfers', parent: '/pets', auth: true },
  { path: '/pets/mint', parent: '/pets', auth: true },
  { path: '/pets/mint/:orderId', parent: '/pets/mint', auth: true },
  { path: '/pets/queue', parent: '/pets', auth: true },
  { path: '/pets/activities', parent: '/pets', auth: true },
  { path: '/pets/:petId', parent: '/pets', auth: true },
  { path: '/projects/:projectId', parent: '/projects', auth: true },
  { path: '/t/:taskId', parent: '/tasks', auth: true },
  { path: '/', auth: true },
]

/** Env-only check sheets. */
const CHECK_SHEETS = (import.meta as ImportMeta & { env?: { VITE_CHECK_SHEETS?: string } }).env?.VITE_CHECK_SHEETS === '1'

/** Top-level routes; the dev-only sandbox is left out of production builds. */
export function pageRoutes(dev: boolean): AppRoute[] {
  return ROUTES.filter(
    (route) =>
      route.path !== '/' &&
      route.path !== '/pets' &&
      !route.path.startsWith('/pets/') &&
      (dev || route.path !== '/_lab') &&
      (CHECK_SHEETS || route.path !== '/platform-icons'),
  )
}

/**
 * Pages that need no help entry, with the reason. Anything missing from both
 * the help docs and this table fails `apps/api/test/help.test.ts`.
 */
export const HELP_EXEMPT: Record<string, string> = {
  '/platform-icons': '临时检查页，VITE_CHECK_SHEETS=1 才开',
  '/admin': '管理员后台，平时不进来',
  '/admin/analytics': '管理员后台',
  '/admin/analytics/funnel': '管理员后台',
  '/admin/analytics/features': '管理员后台',
  '/admin/analytics/timeline': '管理员后台',
  '/admin/analytics/experiments': '管理员后台',
  '/admin/analytics/experiments/:key': '管理员后台',
  '/admin/pets': '管理员后台',
  '/admin/feedback': '管理员后台',
  '/admin/cobuilds': '管理员开共建',
  '/admin/bounties': '管理员后台',
  '/admin/bounties/:id': '管理员后台',
  '/bounties/:id/deliver': '从悬赏详情的“交付”进入，地址带悬赏 id',
  '/bounties/:id/deliveries/:deliveryId': '从悬赏详情的交付列表进入，地址带交付 id',
  '/bounties/:id/dispute': '从交付预览的“申请平台介入”或悬赏详情进入',
  '/cobuild/:id/new': '从共建的任务板进入，地址带共建 id',
  '/cobuild/:id/cards/:cardId': '从共建的任务板进入，地址带卡 id',
  '/cobuild/:id/votes/:voteId': '从共建里的投票进入，地址带投票 id',
  '/cobuild/:id/submissions/:submissionId': '从共建的提交列表进入，地址带提交 id',
  '/pages/:id/compare': '从网页详情的「更多」进入，地址带网页 id',
  '/share/:token': '分享链接自带令牌，从作品或网页里复制',
  '/shared/:token': '同上，接口历史写法',
  '/v/:token': '网页分享链接自带令牌，要登录',
  '/app/:appId': '装成插件后会从「我的」进入，地址带应用 id；现在直接打开会说没有安装',
  '/t/:taskId': '对话详情要带 id，入口在首页列表',
  '/side/:taskId': '任务要带 id，入口在任务列表',
  '/side/new': '新建任务的中转页，建好就换成具体 id',
  '/files': '「我的」页里的文件卡',
  '/tasks': '消息页任务段的“全部”，电脑左栏直接列任务',
  '/me': '手机底栏的顶层页，入口就在底栏',
  '/dm/:taskId': '入口在通讯录，私聊有具体 id',
  '/group/:groupId': '入口在通讯录和左栏的群聊，群有具体 id',
  '/add/:userId': '名片链接自带用户 id，入口在通讯录「我的名片」',
  '/_lab': '开发用的组件样例',
  '/pets/queue': '设计队列只有管理员看得到',
  '/welcome': '第一次选噜噜的引导页，选完就离开',
  '/pets/machines/:id': '扭蛋机从商店首屏进入',
  '/help/:page': '帮助页之间互链，总目录在 /help',
  '/settings/notifications': '设置列表里的子页',
  '/settings/data': '设置列表里的子页',
  '/settings/wechat': '旧地址，跳到连接里的微信',
  '/settings/connectors': '旧地址，跳到连接首页',
  '/settings/connectors/install': '旧地址，跳转到新的安装页',
  '/settings/connectors/:id': '旧地址，跳到新的连接详情',
  '/settings/connect/add': '从找更多进来',
  '/settings/connect/catalog/:id': '从连接首页点平台进来',
  '/settings/connect/catalog/:id/install': '从平台详情点安装进来',
  '/settings/connect/installed/:id': '从连接首页点已装的进来',
  '/settings/connect/:source/*': '从找更多点具体条目进来',
  '/settings/connect/install/:source/*': '从市场详情点安装进来',
  '/settings/connect/oauth': '授权平台跳回来的过渡页',
  '/messages': '底栏的消息入口',
  '/notifications': '消息页标题行的铃铛，电脑上还有左栏左下角',
  '/group/:groupId/settings': '从群页的群设置进来',
  '/scheduled/new': '从定时页新建进来',
  '/group/new': '从消息页和通讯录的建群进来',
  '/scheduled/:id': '从定时卡片点标题进来',
}

/** Convert a route path (`:param` for one segment, trailing `/*` for any nested subpath) to a matcher. */
export function routeToRegex(path: string): RegExp {
  return new RegExp(`^${path.replaceAll(/:[^/]+/g, '[^/]+').replace(/\/\*$/, '(?:/.*)?')}$`)
}

/** Route patterns as regexes, `:param` matching one path segment and trailing `/*` matching nested paths. */
export function routeMatchers(): RegExp[] {
  return ROUTES.map((route) => routeToRegex(route.path))
}

export function matchesRoute(path: string): boolean {
  return routeMatchers().some((pattern) => pattern.test(path))
}
