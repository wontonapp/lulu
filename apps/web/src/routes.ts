/**
 * Every page path in one place. App.tsx only maps these to elements; the help
 * contract test reads the list to check that every page has a help entry and
 * that every link in the help docs opens a real page.
 */
export interface AppRoute {
  path: string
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
  { path: '/help' },
  { path: '/help/:page' },
  { path: '/contacts', auth: true },
  { path: '/add/:userId', auth: true },
  { path: '/dm/:taskId', auth: true },
  { path: '/group/face', auth: true },
  { path: '/group/:groupId/settings', auth: true },
  { path: '/group/:groupId', auth: true },
  { path: '/share/:token', auth: true },
  { path: '/shared/:token', auth: true },
  { path: '/scheduled', auth: true },
  { path: '/scheduled/new', auth: true },
  { path: '/scheduled/:id', auth: true },
  { path: '/tasks', auth: true },
  { path: '/projects', auth: true },
  { path: '/side/new', auth: true },
  { path: '/side/:taskId', auth: true },
  { path: '/memory', auth: true },
  { path: '/settings', auth: true },
  { path: '/settings/profile', auth: true },
  { path: '/settings/quota', auth: true },
  { path: '/settings/notifications', auth: true },
  { path: '/settings/display', auth: true },
  { path: '/settings/data', auth: true },
  { path: '/settings/models', auth: true },
  { path: '/settings/wechat', auth: true },
  { path: '/settings/connectors', auth: true },
  { path: '/settings/connectors/install', auth: true },
  { path: '/settings/connectors/:id', auth: true },
  { path: '/settings/lulu', auth: true },
  { path: '/me', auth: true },
  { path: '/messages', auth: true },
  { path: '/notifications', auth: true },
  { path: '/sides', auth: true },
  { path: '/_lab' },
  { path: '/pages', auth: true },
  { path: '/pages/:id', auth: true },
  { path: '/v/:token', auth: true },
  { path: '/admin', auth: true, admin: true },
  { path: '/admin/analytics', auth: true, admin: true },
  { path: '/admin/analytics/funnel', auth: true, admin: true },
  { path: '/admin/analytics/features', auth: true, admin: true },
  { path: '/admin/analytics/timeline', auth: true, admin: true },
  { path: '/admin/analytics/experiments', auth: true, admin: true },
  { path: '/admin/analytics/experiments/:key', auth: true, admin: true },
  { path: '/admin/pets', auth: true, admin: true },
  { path: '/admin/cobuilds', auth: true, admin: true },
  { path: '/pets', auth: true },
  { path: '/welcome', auth: true },
  { path: '/pets/starter', auth: true },
  { path: '/pets/shop', auth: true },
  { path: '/pets/shop/:itemId', auth: true },
  { path: '/pets/machines/:id', auth: true },
  { path: '/pets/transfers', auth: true },
  { path: '/pets/mint', auth: true },
  { path: '/pets/mint/:orderId', auth: true },
  { path: '/pets/queue', auth: true },
  { path: '/pets/activities', auth: true },
  { path: '/pets/bounties', auth: true },
  { path: '/pets/:petId', auth: true },
  { path: '/projects/:projectId', auth: true },
  { path: '/t/:taskId', auth: true },
  { path: '/', auth: true },
]

/** Top-level routes; the dev-only sandbox is left out of production builds. */
export function pageRoutes(dev: boolean): AppRoute[] {
  return ROUTES.filter((route) => route.path !== '/' && route.path !== '/pets' && !route.path.startsWith('/pets/') && (dev || route.path !== '/_lab'))
}

/**
 * Pages that need no help entry, with the reason. Anything missing from both
 * the help docs and this table fails `apps/api/test/help.test.ts`.
 */
export const HELP_EXEMPT: Record<string, string> = {
  '/admin': '管理员后台，同事平时不进来',
  '/admin/analytics': '管理员后台',
  '/admin/analytics/funnel': '管理员后台',
  '/admin/analytics/features': '管理员后台',
  '/admin/analytics/timeline': '管理员后台',
  '/admin/analytics/experiments': '管理员后台',
  '/admin/analytics/experiments/:key': '管理员后台',
  '/admin/pets': '管理员后台',
  '/admin/cobuilds': '管理员开共建',
  '/share/:token': '分享链接自带令牌，从作品或网页里复制',
  '/shared/:token': '同上，接口历史写法',
  '/v/:token': '网页分享链接自带令牌，要登录',
  '/t/:taskId': '任务详情要带任务 id，入口在首页任务列表',
  '/side/:taskId': '旁聊就是任务页，入口在左侧旁聊列表',
  '/side/new': '新建旁聊的中转页，建好就换成具体 id',
  '/tasks': '左侧栏直接列任务卡',
  '/projects': '左侧栏有项目入口',
  '/memory': '入口在对话右上角',
  '/settings': '入口在对话右上角',
  '/me': '手机底栏的顶层页，入口就在底栏',
  '/dm/:taskId': '入口在通讯录，私聊有具体 id',
  '/group/:groupId': '入口在通讯录和左栏的群聊，群有具体 id',
  '/add/:userId': '名片链接自带用户 id，入口在通讯录「我的名片」',
  '/_lab': '开发用的组件样例',
  '/pets/queue': '设计队列只有管理员看得到',
  '/welcome': '第一次选噜噜的引导页，选完就离开',
  '/pets/machines/:id': '扭蛋机从商店首屏进入',
  '/help/:page': '帮助页之间互链，总目录在 /help',
  '/settings/profile': '设置列表里的子页',
  '/settings/quota': '设置列表里的子页',
  '/settings/notifications': '设置列表里的子页',
  '/settings/display': '设置列表里的子页',
  '/settings/data': '设置列表里的子页',
  '/settings/models': '设置列表里的子页',
  '/settings/wechat': '设置列表里的子页',
  '/settings/connectors': '设置列表里的子页',
  '/settings/connectors/install': '从连接器列表点安装进来',
  '/settings/connectors/:id': '从连接器列表点具体一个进来',
  '/settings/lulu': '从我的页头像进来',
  '/messages': '底栏的消息入口',
  '/notifications': '底栏可放的通知入口',
  '/sides': '头像列表的“全部旁聊”',
  '/group/:groupId/settings': '从群页的群设置进来',
  '/scheduled/new': '从定时任务页新建进来',
  '/scheduled/:id': '从定时任务卡片点标题进来',
}

/** Route patterns as regexes, `:param` matching one path segment. */
export function routeMatchers(): RegExp[] {
  return ROUTES.map((route) => new RegExp(`^${route.path.replace(/:[^/]+/g, '[^/]+')}$`))
}

export function matchesRoute(path: string): boolean {
  return routeMatchers().some((pattern) => pattern.test(path))
}
