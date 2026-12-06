import { describeError, type ErrorCopy } from '@/lib/errors'

export const KIND: Record<string, string> = { character: '角色', transform: '药水' }

/** Manifest animal ids are English; cards show these instead. */
export const ANIMAL: Record<string, string> = {
  axolotl: '六六',
  bear: '熊熊',
  bunny: '兔兔',
  rabbit: '兔兔',
  calico: '小花',
  cat: '小灰',
  'cat-white': '小白',
  chick: '啾啾',
  dragon: '龙宝',
  dog: '汪汪',
  fox: '狸狸',
  frog: '呱呱',
  ghost: '飘飘',
  hamster: '囤囤',
  hedgehog: '球球',
  koala: '抱抱',
  lamb: '咩咩',
  sheep: '咩咩',
  lion: '吼吼',
  otter: '獭獭',
  owl: '咕咕',
  panda: '滚滚',
  penguin: '摇摇',
  pig: '哼哼',
  'red-panda': '火火',
  redpanda: '火火',
  seal: '拍拍',
  tiger: '虎虎',
}

export const VIA: Record<string, string> = {
  default: '默认角色',
  mint: '自己设计',
  buy: '商店购买',
  gift: '好友赠送',
  activity: '活动获得',
}

export const ITEM_STATE = (item: { status: string; listed: boolean; remaining: number | null }): { text: string; tone: string } => {
  if (item.status === 'frozen') return { text: '已冻结', tone: 'danger' }
  if (item.status === 'retired') return { text: '已下架', tone: 'muted' }
  if (item.remaining === 0) return { text: '已售罄', tone: 'muted' }
  if (item.listed) return { text: '在售', tone: 'ok' }
  return { text: '未上架', tone: 'muted' }
}

export const POTION_STATE: Record<string, { text: string; tone: string }> = {
  unused: { text: '未使用', tone: 'ok' },
  generating: { text: '生成中', tone: 'seal' },
  used: { text: '已使用', tone: 'muted' },
  revoked: { text: '已吊销', tone: 'danger' },
}

export const BOUNTY_STATE: Record<string, { text: string; tone: string }> = {
  open: { text: '开放中', tone: 'ok' },
  taken: { text: '进行中', tone: 'seal' },
  delivered: { text: '已交付', tone: 'info' },
  paid: { text: '已完成', tone: 'muted' },
  cancelled: { text: '已取消', tone: 'muted' },
}

export const ORDER_STATE: Record<string, { text: string; tone: string }> = {
  drafting: { text: '生成中', tone: 'seal' },
  review: { text: '待确认', tone: 'warn' },
  minted: { text: '已设计', tone: 'ok' },
  abandoned: { text: '已放弃', tone: 'muted' },
}

export const REASON: Record<string, string> = {
  grant: '平台发放',
  checkin: '每日签到',
  daily_task: '每日任务',
  activity_reward: '活动奖励',
  invite_reward: '邀请奖励',
  mint_hold: '设计预扣',
  mint_settle: '设计结算',
  mint_extra: '加购草稿',
  refund: '预扣退回',
  sale_buy: '商店购买',
  sale_income: '售出收入',
  platform_fee: '平台抽成',
  operator_buy: '购入经营权',
  operator_sell: '出让经营权',
  bounty_hold: '悬赏托管',
  bounty_pay: '悬赏入账',
  bounty_refund: '悬赏退回',
  topup: '充值',
}

export const LEDGER_TYPE: Record<string, string> = {
  mint: '设计',
  sale: '售出',
  drink: '喝药水',
  operator_transfer: '经营权转让',
  list: '上架',
  delist: '下架',
  freeze: '冻结',
  revoke: '吊销',
  grant: '发放',
}

export const ACTIVITY_KIND: Record<string, string> = {
  checkin: '签到',
  daily_task: '每日任务',
  campaign: '限时活动',
  invite: '邀请',
}

export function rewardText(reward: { type: string; amount?: number; tradable?: boolean; count?: number }): string {
  if (reward.type === 'credits') return `+${reward.amount ?? 0} 点${reward.tradable === false ? '（不可交易）' : ''}`
  if (reward.type === 'potion') return '1 瓶药水'
  return '1 只噜噜'
}

/** Backend categories the pet pages know; everything else falls back. */
const COPY: Record<string, { title: string; hint: string }> = {
  not_found: { title: '找不到了', hint: '它可能已经下架、被领走，或者不属于你。' },
  forbidden: { title: '没有权限', hint: '这项操作只有管理员能做。' },
  conflict: { title: '状态已经变了', hint: '刷新一下再看最新的情况。' },
  frozen: { title: '这件作品已被冻结', hint: '冻结期间暂停交易，已发出的噜噜和药水也不能再用。' },
  not_listed: { title: '这件作品没在卖', hint: '等经营者上架以后再来。' },
  gacha_only: { title: '官方作品不直接卖', hint: '去扭蛋机试试。' },
  sold_out: { title: '来晚一步', hint: '这一批已经送完、卖完了。' },
  insufficient_credits: { title: '点不够', hint: '还差一些，去活动页做做任务就能领点。' },
  not_operator: { title: '你不是这件作品的经营者', hint: '经营权可能已经转给别人。' },
  not_owner: { title: '这不是你的', hint: '噜噜、药水或悬赏属于别人。' },
  limit_reached: { title: '今天做够十单了', hint: '明天再来。' },
  already_claimed: { title: '今天领过了', hint: '明天再来。' },
  starter_taken: { title: '已经选过猫了', hint: '每只猫只能选一只当第一只。' },
  not_eligible: { title: '还差一步', hint: '照着上面的提示做完再来。' },
  activity_ended: { title: '活动已经结束', hint: '看看还有没有别的活动。' },
  invalid_input: { title: '填写的内容不对', hint: '检查一下标出的地方。' },
  generator_not_connected: { title: '视频生成服务还没接上', hint: '药水和设计暂时用不了，额度不会扣。' },
  similar_exists: { title: '已经有很像的了', hint: '改一改颜色或配饰再试试，没有扣点。' },
  similar_check_failed: { title: '查重暂时没跑完', hint: '上游模型出错了，没有扣点，可以直接重试。' },
  model_unavailable: { title: '设计师那边出错，这一单没开成', hint: '描述还在，没有扣点；直接再提交一次，还不行就看详情。' },
  upstream_timeout: { title: '设计师想太久了', hint: '没有扣点，等一会儿再提交一次。' },
  generator_failed: { title: '生成没有成功', hint: '药水还留在背包里，可以稍后再试。' },
  image_audit: { title: '这版画得不对', hint: '换一版再来，药水会留在背包里。' },
  frame_off: { title: '生成的画面跑偏了', hint: '换种子重出一次还是不行；药水还在背包里，可以稍后再试。' },
  audit_unavailable: { title: '画面审核没跑完', hint: '上游模型出错了，药水还在背包里；可以稍后再试。' },
  backend_unavailable: { title: '生成机器暂时连不上', hint: '已经自动重试过，没有扣次数，稍后再试。' },
  image_backend_not_connected: { title: '新角色和换外观还得等等', hint: '生图还没接上，这次没有扣次数；改成纯动作描述就好。' },
  network: { title: '网络断开了', hint: '检查网络后重试。' },
  timeout: { title: '请求等太久了', hint: '服务可能正忙，稍后重试。' },
  api_down: { title: '服务器正在更新', hint: '等几秒再试，页面不用刷新。' },
  unauthorized: { title: '登录已过期', hint: '重新登录后接着做。' },
}

/** Codes whose server message carries specifics (names, machines, reasons). */
const SPECIFIC = new Set(['invalid_input', 'quota_exceeded', 'similar_exists', 'backend_unavailable', 'image_backend_not_connected'])

export function petError(error: unknown): ErrorCopy {
  const base = describeError(error)
  const copy = COPY[base.code]
  if (!copy) return { ...base, title: '操作没成功', hint: '稍后再试一次。' }
  return { ...base, ...copy, ...(SPECIFIC.has(base.code) ? { hint: base.hint } : {}) }
}
