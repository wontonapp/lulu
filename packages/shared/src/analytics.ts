/**
 * One catalog for every behaviour event. Objects outside this file may only
 * send names and property values declared here; `validateEvent` is the runtime
 * gate and `PropsOf` the compile-time one.
 *
 * Behaviour only: free strings stay under 80 characters, nothing that is
 * message text, a file name, a prompt, a token or page content goes in props.
 */

type PropDef =
  | { type: 'string'; optional?: true }
  | { type: 'number'; optional?: true }
  | { type: 'boolean'; optional?: true }
  | { type: 'enum'; options: readonly string[]; optional?: true }

const text = { type: 'string' } as const
const count = { type: 'number' } as const
const optionalCount = { type: 'number', optional: true } as const
const flag = { type: 'boolean' } as const
const oneOf = (...options: string[]): PropDef => ({ type: 'enum', options })

type ValueOf<P extends PropDef> = P extends { type: 'enum'; options: infer Options extends readonly string[] }
  ? Options[number]
  : P extends { type: 'number' }
    ? number
    : P extends { type: 'boolean' }
      ? boolean
      : string

export const ANALYTICS_FEATURES = {
  account: '账号',
  onboarding: '新手引导',
  chat: '聊天',
  task: '任务',
  connector: '连接器',
  wechat: '微信',
  lulu: '噜噜主动',
  social: '好友与群聊',
  mint: '设计',
  gacha: '扭蛋',
  potion: '药水',
  trade: '交易',
  bounty: '悬赏',
  checkin: '签到',
  cobuild: '共建',
  quota: '用量上限',
  web: '网页',
  experiment: '实验',
} as const

export type AnalyticsFeature = keyof typeof ANALYTICS_FEATURES

const TASK_KINDS = oneOf('main', 'side', 'task', 'friend', 'group', 'cobuild')
const MESSAGE_KINDS = oneOf('main', 'side', 'dm', 'group', 'task', 'cobuild')

export const ANALYTICS_EVENTS = {
  'auth.register': { feature: 'account', props: {} },
  'auth.login': { feature: 'account', props: {} },
  'auth.logout': { feature: 'account', props: {} },
  'onboarding.step': { feature: 'onboarding', props: { step: oneOf('start', 'pet_picked', 'named', 'first_message', 'need_saved', 'quiet_saved', 'platforms_skipped', 'skipped', 'all_skipped', 'completed') } },
  'onboarding.completed': { feature: 'onboarding', props: {} },
  'message.sent': {
    feature: 'chat',
    props: { kind: MESSAGE_KINDS, chars: count, afterProactiveMs: optionalCount },
  },
  'side.opened': { feature: 'chat', props: {} },
  'chat.seen': { feature: 'chat', props: { kind: MESSAGE_KINDS, ms: count } },
  'chat.first_token': { feature: 'chat', props: { kind: MESSAGE_KINDS, ms: count } },
  'chat.fast_reply': { feature: 'chat', props: { intent: oneOf('answered', 'steer', 'stop', 'new_work'), ms: count, tokens: count } },
  'suggest.shown': { feature: 'chat', props: { source: oneOf('history', 'followup', 'autocomplete'), surface: oneOf('desktop', 'mobile') } },
  'suggest.accepted': { feature: 'chat', props: { source: oneOf('history', 'followup', 'autocomplete'), surface: oneOf('desktop', 'mobile') } },
  'task.started': { feature: 'task', props: { kind: TASK_KINDS } },
  'task.finished': { feature: 'task', props: { kind: TASK_KINDS, durationMs: count } },
  'task.failed': { feature: 'task', props: { kind: TASK_KINDS, durationMs: count, cause: text } },
  'task.waiting': { feature: 'task', props: { kind: TASK_KINDS, durationMs: count } },
  'task.stopped': { feature: 'task', props: { kind: TASK_KINDS, durationMs: count, where: oneOf('queued', 'running', 'waiting') } },
  'connector.viewed': { feature: 'connector', props: { source: text } },
  'connector.connected': { feature: 'connector', props: { catalog: text } },
  'connector.failed': { feature: 'connector', props: { catalog: text, reason: text } },
  'connector.disconnected': { feature: 'connector', props: { catalog: text } },
  'wechat.bound': { feature: 'wechat', props: { catalog: text } },
  'lulu.proactive': { feature: 'lulu', props: {} },
  'lulu.replied': { feature: 'lulu', props: { delayMs: count } },
  'friend.requested': { feature: 'social', props: {} },
  'friend.accepted': { feature: 'social', props: {} },
  'group.created': { feature: 'social', props: {} },
  'group.joined': { feature: 'social', props: {} },
  'mint.order_created': { feature: 'mint', props: { kind: oneOf('character', 'transform') } },
  'gacha.opened': { feature: 'gacha', props: {} },
  'potion.used': { feature: 'potion', props: {} },
  'trade.created': { feature: 'trade', props: {} },
  'trade.decided': { feature: 'trade', props: { accept: flag } },
  'bounty.created': { feature: 'bounty', props: {} },
  'bounty.taken': { feature: 'bounty', props: {} },
  'bounty.delivered': { feature: 'bounty', props: {} },
  'bounty.accepted': { feature: 'bounty', props: {} },
  'bounty.settled': { feature: 'bounty', props: {} },
  'checkin.done': { feature: 'checkin', props: {} },
  'cobuild.task_started': { feature: 'cobuild', props: {} },
  'quota.hit': { feature: 'quota', props: { scope: oneOf('all', 'chat', 'group'), action: oneOf('pause', 'remind') } },
  'page.view': { feature: 'web', props: { route: text } },
  'page.openMs': { feature: 'web', props: { route: text, ms: count } },
  'nav.click': { feature: 'web', props: { tab: oneOf('chat', 'me') } },
  'ui.click': { feature: 'web', props: { target: text, where: text } },
  'error.shown': { feature: 'web', props: { code: text, route: text } },
  'error.retry': { feature: 'web', props: { code: text, route: text } },
  'experiment.exposure': { feature: 'experiment', props: { key: text, variant: text } },
} as const satisfies Record<string, { feature: AnalyticsFeature; props: Record<string, PropDef> }>

export type AnalyticsEventName = keyof typeof ANALYTICS_EVENTS
type EventProps<N extends AnalyticsEventName> = (typeof ANALYTICS_EVENTS)[N]['props']

type PropValue<P> = P extends PropDef ? ValueOf<P> : never
type OptionalKeys<N extends AnalyticsEventName> = {
  [K in keyof EventProps<N>]: EventProps<N>[K] extends { optional: true } ? K : never
}[keyof EventProps<N>]

export type PropsOf<N extends AnalyticsEventName> = {
  [K in Exclude<keyof EventProps<N>, OptionalKeys<N>>]: PropValue<EventProps<N>[K]>
} & {
  [K in OptionalKeys<N>]?: PropValue<EventProps<N>[K]>
}

export type AnalyticsPropValue = string | number | boolean
export type AnalyticsProps = Record<string, AnalyticsPropValue>

export type EventCheck =
  | { ok: true; name: AnalyticsEventName; feature: AnalyticsFeature; props: AnalyticsProps }
  | { ok: false; reason: string }

const MAX_STRING = 80

/** Unknown names and fields fail instead of silently widening the table. */
/** Every event has a Chinese name; pages never print the wire name. */
export const ANALYTICS_EVENT_LABELS: Record<AnalyticsEventName, string> = {
  'auth.register': '注册',
  'auth.login': '登录',
  'auth.logout': '退出登录',
  'onboarding.step': '新手引导一步',
  'onboarding.completed': '走完新手引导',
  'message.sent': '发消息',
  'side.opened': '开临时会话',
  'chat.seen': '噜噜看到消息',
  'chat.first_token': '噜噜开口',
  'chat.fast_reply': '噜噜先回一句',
  'suggest.shown': '显示输入建议',
  'suggest.accepted': '采纳输入建议',
  'task.started': '任务开始',
  'task.finished': '任务完成',
  'task.failed': '任务失败',
  'task.waiting': '等用户回答',
  'task.stopped': '任务被停',
  'connector.viewed': '打开连接说明',
  'connector.connected': '连上连接器',
  'connector.failed': '连接器失败',
  'connector.disconnected': '断开连接器',
  'wechat.bound': '绑定企业微信',
  'lulu.proactive': '噜噜主动找人',
  'lulu.replied': '用户回了噜噜',
  'friend.requested': '加好友',
  'friend.accepted': '成为好友',
  'group.created': '建群',
  'group.joined': '入群',
  'mint.order_created': '新建设计单',
  'gacha.opened': '扭蛋',
  'potion.used': '用药水',
  'trade.created': '发起交换',
  'trade.decided': '处理交换',
  'bounty.created': '发悬赏',
  'bounty.taken': '接悬赏',
  'bounty.delivered': '交悬赏',
  'bounty.accepted': '收悬赏',
  'bounty.settled': '结算悬赏',
  'checkin.done': '签到',
  'cobuild.task_started': '开共建卡',
  'quota.hit': '撞到用量上限',
  'page.view': '看页面',
  'page.openMs': '页面打开耗时',
  'nav.click': '点底栏',
  'ui.click': '点按钮',
  'error.shown': '看到错误',
  'error.retry': '重试',
  'experiment.exposure': '进实验组',
}

/** Known property values in Chinese; anything else falls back to 其他. */
export const ANALYTICS_VALUE_LABELS: Record<string, Record<string, string>> = {
  step: { start: '开始引导', pet_picked: '选好噜噜', named: '起好名字', first_message: '在主对话说第一句', need_saved: '记下第一件事', quiet_saved: '定了安静时段', platforms_skipped: '先不连平台', skipped: '跳过一项', all_skipped: '以后再说', completed: '引导完成' },
  kind: { main: '主对话', side: '临时会话', dm: '私聊', group: '群聊', task: '任务', friend: '好友私聊', cobuild: '共建', character: '角色', transform: '药水' },
  where: { queued: '排队中', running: '运行中', waiting: '等回答' },
  intent: { answered: '答一句', steer: '改方向', stop: '停', new_work: '新活' },
  scope: { all: '整个账号', chat: '单个聊天', group: '群' },
  action: { pause: '暂停', remind: '提醒' },
  tab: { chat: '对话', me: '我的' },
  device: { phone: '手机', desktop: '电脑', bot: '机器人', unknown: '未知' },
  accept: { true: '接受', false: '拒绝' },
  catalog: { feishu: '飞书', dingtalk: '钉钉', wecom: '企业微信', 'baidu-netdisk': '百度网盘', email: '邮箱' },
  reason: {
    not_installed: '没装', token_invalid: '令牌失效', egress_blocked: '出网被挡', connect_failed: '连不上',
    upstream_error: '上游出错', invalid_input: '输入不对', permission_denied: '没权限', sandbox_unavailable: '沙箱不可用',
  },
  cause: {
    permission_denied: '没权限', blocked_address: '地址被挡', sandbox_unavailable: '沙箱不可用', invalid_input: '输入不对',
    quota_exceeded: '用量上限', model_unavailable: '模型不可用', upstream_error: '上游出错', upstream_timeout: '上游超时',
    tool_failed: '工具失败', tool_timeout: '工具超时', step_limit: '步数上限', upstream_unavailable: '上游不可达',
    context_overflow: '上下文超长', transport_unavailable: '通道不可用', connector_missing: '缺连接器', stopped_by_user: '用户停下',
  },
  target: {
    'chat.send': '发送', 'dm.send': '发私聊', 'group.send': '发群聊', 'side.new': '新建临时会话',
    'onboarding.pick': '选噜噜', 'gacha.draw': '扭一下', 'task.stop': '停任务',
  },
  route: {
    '/': '主对话', '/login': '登录', '/login/forgot': '找回密码', '/login/forgot/:token': '重置密码', '/register': '注册',
    '/help': '帮助', '/help/:page': '帮助页', '/contacts': '通讯录', '/add/:userId': '加好友', '/dm/:taskId': '私聊',
    '/group/:groupId': '群聊', '/share/:token': '分享', '/shared/:token': '分享', '/scheduled': '定时任务', '/tasks': '任务列表',
    '/projects': '项目', '/side/new': '新临时会话', '/side/:taskId': '临时会话', '/memory': '记忆', '/settings': '设置', '/me': '我的',
    '/_lab': '实验室', '/pages': '网页', '/pages/:id': '网页', '/v/:token': '网页分享', '/admin': '管理后台',
    '/admin/pets': '后台噜噜', '/lulu': '噜噜页', '/lulu/persona': '名字和性格', '/lulu/proactive': '安静时段', '/pets': '我的噜噜', '/welcome': '欢迎', '/pets/starter': '选噜噜', '/pets/shop': '商店',
    '/pets/shop/:itemId': '商品', '/pets/machines/:id': '扭蛋机', '/pets/transfers': '交换', '/pets/mint': '设计',
    '/pets/mint/:orderId': '设计单', '/pets/queue': '设计队列', '/pets/activities': '活动', '/bounties': '悬赏', '/bounties/new': '发布悬赏', '/bounties/:id': '悬赏详情',
    '/bounties/:id/deliver': '悬赏交付', '/bounties/:id/deliveries/:deliveryId': '交付预览', '/bounties/:id/dispute': '悬赏介入',
    '/admin/bounties': '后台悬赏', '/admin/bounties/:id': '后台裁定',
    '/pets/:petId': '噜噜详情', '/projects/:projectId': '项目', '/t/:taskId': '任务',
    '/admin/analytics': '分析概览', '/admin/analytics/funnel': '分析漏斗', '/admin/analytics/features': '功能使用',
    '/admin/analytics/timeline': '用户时间线', '/admin/analytics/experiments': '实验', '/admin/analytics/experiments/:key': '实验结果',
  },
  variant: { control: '对照组', variant: '实验组' },
  source: { history: '历史输入', followup: '后续问题', autocomplete: '续写' },
  surface: { desktop: '桌面', mobile: '手机' },
}

function milliseconds(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} 毫秒`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} 秒`
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} 分钟`
  return `${(ms / 3_600_000).toFixed(1)} 小时`
}

export function analyticsEventLabel(name: string): string {
  return ANALYTICS_EVENT_LABELS[name as AnalyticsEventName] ?? '其他'
}

export function analyticsValueLabel(key: string, value: string | number | boolean): string {
  if (typeof value === 'number') {
    if (key === 'chars') return `${value} 字`
    if (key.endsWith('Ms') || key === 'ms') return milliseconds(value)
    return String(value)
  }
  if (typeof value === 'boolean') return ANALYTICS_VALUE_LABELS[key]?.[String(value)] ?? (value ? '是' : '否')
  return ANALYTICS_VALUE_LABELS[key]?.[value] ?? '其他'
}

/** "选好噜噜" style summary: label plus translated fields, never raw JSON. */
export function describeAnalyticsEvent(name: string, props: string | null | undefined): string {
  const label = analyticsEventLabel(name)
  if (!props) return label
  let parsed: Record<string, string | number | boolean>
  try {
    parsed = JSON.parse(props) as Record<string, string | number | boolean>
  } catch {
    return label
  }
  const parts = Object.entries(parsed).map(([key, value]) => analyticsValueLabel(key, value))
  return parts.length === 0 ? label : `${label}（${parts.join('，')}）`
}

export function validateAnalyticsEvent(name: string, props: unknown): EventCheck {
  if (!Object.hasOwn(ANALYTICS_EVENTS, name)) return { ok: false, reason: `unknown event ${name}` }
  const event = ANALYTICS_EVENTS[name as AnalyticsEventName]
  const input = (props ?? {}) as Record<string, unknown>
  const out: AnalyticsProps = {}
  for (const key of Object.keys(input)) {
    if (!Object.hasOwn(event.props, key)) return { ok: false, reason: `${name} has no prop ${key}` }
    if (input[key] === undefined) continue
    const def = event.props[key as keyof typeof event.props] as PropDef
    const value = input[key]
    if (def.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) return { ok: false, reason: `${name}.${key} must be a finite number` }
      out[key] = value
      continue
    }
    if (def.type === 'boolean') {
      if (typeof value !== 'boolean') return { ok: false, reason: `${name}.${key} must be a boolean` }
      out[key] = value
      continue
    }
    if (typeof value !== 'string') return { ok: false, reason: `${name}.${key} must be a string` }
    if (def.type === 'enum' && !def.options.includes(value)) return { ok: false, reason: `${name}.${key} is not one of ${def.options.join(', ')}` }
    if (value.length > MAX_STRING) return { ok: false, reason: `${name}.${key} is longer than ${MAX_STRING}` }
    out[key] = value
  }
  for (const key of Object.keys(event.props)) {
    const def = event.props[key as keyof typeof event.props] as PropDef
    if (!def.optional && !Object.hasOwn(out, key)) return { ok: false, reason: `${name}.${key} is required` }
  }
  return { ok: true, name: name as AnalyticsEventName, feature: event.feature, props: out }
}
