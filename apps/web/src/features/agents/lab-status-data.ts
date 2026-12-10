/** R75 lab sample data; no runtime, only the static preview. */
export type Kind = 'search' | 'browse' | 'file-read' | 'file-write' | 'code' | 'image' | 'connector' | 'skill' | 'subtask' | 'ask' | 'plan' | 'other'
export type Status = 'running' | 'done' | 'failed' | 'waiting' | 'stopped' | 'unknown'
export type Tone = 'run' | 'done' | 'fail' | 'wait' | 'stop' | 'unknown'

export interface Hit {
  title: string
  site: string
  url: string
}

export interface Step {
  id: string
  kind: Kind
  status: Status
  title: string
  target?: string | null
  seconds?: number
  error?: string
  errorCode?: string
  query?: string
  hits?: Hit[]
  page?: { title: string; site: string; url: string }
  file?: { name: string; size: string }
  output?: string
  prompt?: string
  connector?: { name: string; write: boolean; result: string }
  task?: { id: string; title: string; progress: number }
  question?: string
  options?: string[]
  answer?: string
  note?: string
}

export const TOTAL = 10
export const ELAPSED = '1 分 24 秒'

export const STEPS: Step[] = [
  {
    id: 's1',
    kind: 'search',
    status: 'done',
    title: '查了 上海 明天 室内 亲子 展览',
    target: '5 条结果',
    seconds: 1.8,
    query: '上海 明天 室内 亲子 展览',
    hits: [
      { title: '上海科技馆｜明日开放时间与购票', site: 'sstm.org.cn', url: 'https://www.sstm.org.cn/' },
      { title: '上海自然博物馆｜恐龙展和亲子活动', site: 'snhm.org.cn', url: 'https://www.snhm.org.cn/' },
      { title: '上海当代艺术博物馆｜周末亲子导览', site: 'powerstationofart.com', url: 'https://www.powerstationofart.com/' },
      { title: '上海儿童艺术剧场｜12 月演出表', site: 'shcat.com.cn', url: 'https://www.shcat.com.cn/' },
      { title: '下雨天带娃去哪儿？6 个室内去处', site: 'xiaohongshu.com', url: 'https://www.xiaohongshu.com/' },
    ],
  },
  {
    id: 's2',
    kind: 'browse',
    status: 'done',
    title: '看了 上海科技馆｜明日开放时间与购票',
    target: 'sstm.org.cn',
    seconds: 2.4,
    page: { title: '上海科技馆｜明日开放时间与购票', site: 'sstm.org.cn', url: 'https://www.sstm.org.cn/' },
  },
  {
    id: 's3',
    kind: 'browse',
    status: 'done',
    title: '看了 上海自然博物馆｜恐龙展和亲子活动',
    target: 'snhm.org.cn',
    seconds: 3.1,
    page: { title: '上海自然博物馆｜恐龙展和亲子活动', site: 'snhm.org.cn', url: 'https://www.snhm.org.cn/' },
  },
  {
    id: 's4',
    kind: 'browse',
    status: 'done',
    title: '看了 上海当代艺术博物馆｜周末亲子导览',
    target: 'powerstationofart.com',
    seconds: 2.2,
    page: { title: '上海当代艺术博物馆｜周末亲子导览', site: 'powerstationofart.com', url: 'https://www.powerstationofart.com/' },
  },
  {
    id: 's5',
    kind: 'file-write',
    status: 'done',
    title: '写了 亲子展馆预算表.xlsx',
    target: '18.4 KB',
    seconds: 1.1,
    file: { name: '亲子展馆预算表.xlsx', size: '18.4 KB' },
  },
  {
    id: 's6',
    kind: 'code',
    status: 'failed',
    title: '跑代码失败了',
    target: '预算合计',
    seconds: 4.6,
    error: '给表格算合计时，“合计”这一列找不到了',
    errorCode: 'tool_failed · KeyError',
    output: `Traceback (most recent call last):
  File "budget.py", line 12, in <module>
    total = sum(row["合计"] for row in rows)
KeyError: '合计'`,
  },
  {
    id: 's7',
    kind: 'image',
    status: 'done',
    title: '画好了周六的行程海报',
    target: '1 张',
    seconds: 12.7,
    prompt: '周六亲子展馆行程海报，暖色，三个备选',
  },
  {
    id: 's8',
    kind: 'connector',
    status: 'done',
    title: '在飞书日历里加了「上海科技馆」',
    target: '飞书日历 · 写',
    seconds: 1.6,
    connector: { name: '飞书日历', write: true, result: '周六 15:00 已加日程，提前 1 小时提醒' },
  },
  {
    id: 's9',
    kind: 'subtask',
    status: 'done',
    title: '派了一件后台的事',
    target: '40%',
    seconds: 2.1,
    task: { id: 't1', title: '比对三家展馆的停车费', progress: 40 },
  },
  {
    id: 's10',
    kind: 'ask',
    status: 'waiting',
    title: '在等你回答',
    target: null,
    seconds: 38,
    question: '科技馆和自然博物馆都还有票，要订哪家、订几张？',
    options: ['科技馆，2 张', '自然博物馆，2 张', '先不订'],
  },
]

export interface Scene {
  /** How many steps are visible; 0 means the whole round. */
  rows: number
  open?: string
  panel: boolean
  patch?: Record<string, Partial<Step>>
  answered?: string
  tasks?: { id: string; title: string; progress: number; status: string }[]
  /** Status-strip state when the visible tail is not enough. */
  strip?: { tone: Tone; text: string }
  done?: boolean
  entryOpen?: string
  history?: boolean
  stopped?: boolean
  stopping?: boolean
  queue?: boolean
}

export const SCENES: Record<string, Scene> = {
  strip: {
    rows: 1,
    panel: false,
    patch: { s1: { status: 'running', target: null, title: '在查 上海 明天 室内 亲子 展览' } },
  },
  search: {
    rows: 1,
    open: 's1',
    panel: true,
    patch: { s1: { status: 'running', target: null, title: '在查 上海 明天 室内 亲子 展览' } },
  },
  browse: { rows: 4, open: 's3', panel: true, patch: { s4: { status: 'running', title: '在看 上海当代艺术博物馆｜周末亲子导览' } } },
  file: { rows: 5, open: 's5', panel: true },
  'code-fail': { rows: 6, open: 's6', panel: true },
  image: { rows: 7, open: 's7', panel: true },
  connector: { rows: 9, open: 's8', panel: true },
  ask: { rows: 10, open: 's10', panel: true, tasks: [{ id: 't1', title: '比对三家展馆的停车费', progress: 40, status: 'running' }] },
  tasks: {
    rows: 10,
    panel: true,
    tasks: [
      { id: 't1', title: '比对三家展馆的停车费', progress: 40, status: 'running' },
      { id: 't2', title: '把行程发给妈妈', progress: 0, status: 'queued' },
    ],
  },
  done: {
    rows: 10,
    panel: true,
    done: true,
    answered: '科技馆，2 张',
    patch: {
      s6: { status: 'done', target: null, title: '算好了预算合计', error: undefined, errorCode: undefined },
      s9: { target: null, task: { id: 't1', title: '比完了三家展馆的停车费', progress: 100 } },
      s10: { status: 'done', title: '订了科技馆 2 张票' },
    },
    tasks: [{ id: 't1', title: '比对三家展馆的停车费', progress: 100, status: 'done' }],
  },
  unknown: {
    rows: 10,
    open: 's10',
    panel: true,
    patch: { s10: { kind: 'other', status: 'unknown', target: null, title: '整理停车和午饭的备选', question: undefined, options: undefined, note: '刚才服务中断，这一步是否完成不确定' } },
  },
  stopping: {
    rows: 6,
    open: 's6',
    panel: true,
    stopping: true,
    patch: { s6: { status: 'running', title: '在算预算合计', error: undefined, errorCode: undefined, output: '读取预算表成功，12 行\n正在计算合计…' } },
  },
  stopped: {
    rows: 6,
    open: 's6',
    panel: true,
    stopped: true,
    patch: {
      s6: {
        status: 'stopped',
        title: '停下了：算预算合计',
        error: undefined,
        errorCode: undefined,
        note: '停下了，已经读到第 12 行',
        output: '读取预算表成功，12 行\n正在计算合计…',
      },
    },
  },
  reply: {
    rows: 10,
    panel: false,
    done: true,
    patch: { s6: { status: 'done', target: null, title: '算好了预算合计', error: undefined, errorCode: undefined }, s9: { target: null }, s10: { status: 'done', title: '订了科技馆 2 张票' } },
  },
  'reply-open': {
    rows: 10,
    panel: false,
    done: true,
    entryOpen: 'r3',
    patch: { s6: { status: 'done', target: null, title: '算好了预算合计', error: undefined, errorCode: undefined }, s9: { target: null }, s10: { status: 'done', title: '订了科技馆 2 张票' } },
  },
  history: {
    rows: 10,
    panel: false,
    done: true,
    history: true,
    patch: { s6: { status: 'done', target: null, title: '算好了预算合计', error: undefined, errorCode: undefined }, s9: { target: null }, s10: { status: 'done', title: '订了科技馆 2 张票' } },
  },
  'history-open': {
    rows: 10,
    panel: false,
    done: true,
    history: true,
    entryOpen: 'r1',
    patch: { s6: { status: 'done', target: null, title: '算好了预算合计', error: undefined, errorCode: undefined }, s9: { target: null }, s10: { status: 'done', title: '订了科技馆 2 张票' } },
  },
}

export interface EarlierReply {
  id: string
  user: string
  reply: string
  duration: string
  failed?: boolean
  steps: Step[]
}

export const EARLIER: EarlierReply[] = [
  {
    id: 'r4',
    user: '明天天气怎么样',
    reply: '明天多云，18–24 度，下午有风。',
    duration: '3 秒',
    steps: STEPS.filter((step) => step.id === 's1').map((step) => ({ ...step, title: '查了 明天 上海 天气', status: 'done', seconds: 3 })),
  },
  {
    id: 'r5',
    user: '给我做一张周末清单',
    reply: '清单做好了，附在下面。',
    duration: '9 秒',
    steps: STEPS.filter((step) => ['s1', 's5'].includes(step.id)).map((step) => ({ ...step, status: 'done', seconds: 4.5 })),
  },
  {
    id: 'r6',
    user: '把清单发给妈妈',
    reply: '已经发到微信。',
    duration: '2 秒',
    steps: STEPS.filter((step) => step.id === 's8').map((step) => ({ ...step, status: 'done', seconds: 2 })),
  },
  {
    id: 'r7',
    user: '收藏一下科技馆的页面',
    reply: '收藏好了，周六的票也看过了。',
    duration: '5 秒',
    steps: STEPS.filter((step) => ['s1', 's4'].includes(step.id)).map((step) => ({ ...step, status: 'done', seconds: 2.5 })),
  },
  {
    id: 'r1',
    user: '这周末带孩子去哪儿好',
    reply: '找到 3 个周末去处，已经列成一页。',
    duration: '11 秒',
    steps: STEPS.filter((step) => ['s1', 's2', 's3', 's4'].includes(step.id)).map((step) => ({ ...step, status: 'done', seconds: 2.4 })),
  },
  {
    id: 'r2',
    user: '把预算表算一下',
    reply: '表格没算成，先放这儿。',
    duration: '6 秒',
    failed: true,
    steps: STEPS.filter((step) => ['s5', 's6'].includes(step.id)),
  },
]

