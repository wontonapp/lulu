import { ApiError } from './api'

/** Plain-language copy per error category; the API gives the category. */
const COPY: Record<string, { title: string; hint: string }> = {
  unauthorized: { title: '登录已过期', hint: '重新登录后接着做，打过的话和传过的文件都还在。' },
  forbidden: { title: '没有权限', hint: '这项操作只有管理员或有写权限的成员能做。' },
  read_only: { title: '你在这个项目里是只读成员', hint: '让项目创建者把你改成可编辑，或者用你自己的任务。' },
  rate_limited: { title: '试得太频繁了', hint: '等提示的秒数再试；密码忘了先联系管理员。' },
  account_disabled: { title: '账号已停用', hint: '联系管理员重新启用。' },
  invalid_input: { title: '输入有误', hint: '检查一下内容再试。' },
  not_found: { title: '找不到了', hint: '它可能已被删除，或者不属于你。' },
  conflict: { title: '状态已经变了', hint: '刷新一下再试。' },
  quota_exceeded: { title: '暂时排不上', hint: '同时跑的任务太多或空间满了，等别的任务结束或清掉一些文件再试。' },
  model_unavailable: { title: '服务暂时连不上', hint: '网络或服务出了点问题。点“接着做”再试一次，不用重打。' },
  sandbox_unavailable: { title: '噜噜的电脑没打开', hint: '稍等半分钟，再点“接着做”。' },
  preview_not_published: { title: '预览还没发布', hint: '先发布网页预览，再打开返回的地址。' },
  target_unreachable: { title: '地址连不上', hint: '确认服务在跑，或者换一个沙箱里能访问的地址。' },
  upstream_unavailable: { title: '外部服务不可用', hint: '搜索或网页服务没响应，过一会儿点“接着做”。' },
  upstream_timeout: { title: '模型太久没回话，先停下', hint: '点“接着做”会接着往下做，已经上传的文件都还在。' },
  tool_timeout: { title: '这一步太久了，先停下', hint: '点“接着做”会换个做法接着来。' },
  blocked_address: { title: '这个地址在内网，出于安全不能访问', hint: '去掉内网地址，或者让管理员把网段加进抓取放行表。' },
  step_limit: { title: '这次做得太久了，先停下', hint: '已经做的都留着。点“接着做”从半路继续，或“重来一次”从头做。' },
  tool_failed: { title: '有一步没做成，任务停下了', hint: '点“接着做”换个做法再试，已经上传的文件都还在。' },
  internal: { title: '出了点问题，任务停下了', hint: '点“接着做”再试；一直这样请告诉管理员。' },
  network: { title: '网络断开了', hint: '网络好了会自动刷新；点重试现在也可以。' },
  timeout: { title: '服务没有响应', hint: '后端可能正忙，过一会儿点“接着做”。' },
  api_down: { title: '服务器正在更新', hint: '稍等几秒，它会自动回来，页面不用刷新。' },
  not_wired: { title: '这项功能后端还没接通', hint: '界面已就绪，等后端接口上线后自动可用。' },
  bad_response: { title: '服务返回了看不懂的内容', hint: '稍后重试；一直这样请告诉管理员。' },
  cross_site: { title: '这次请求来源不对', hint: '刷新页面再试；一直这样请告诉管理员。' },
  cookie_conflict: { title: '登录状态打架了', hint: '浏览器里有重复的登录 cookie，重新登录一次清掉。' },
  bad_ticket: { title: '直连票据不对或过期', hint: '刷新页面会自动换一张；不行就走主站地址。' },
  bad_scope: { title: '这张票据不覆盖这个地址', hint: '回主站页面重试。' },
  starter_taken: { title: '已经选过猫了', hint: '每只猫只能选一只当第一只。' },
  already_claimed: { title: '已经领过了', hint: '明天刷新以后再来。' },
  not_eligible: { title: '条件还没满足', hint: '按提示做完再来领。' },
  activity_ended: { title: '活动结束了', hint: '看看还有没有别的活动。' },
  insufficient_credits: { title: '点不够', hint: '不可交易的点只能用来设计；去活动页做任务领点。' },
  sold_out: { title: '已经卖完了', hint: '份数被买走了，看看别的。' },
  not_operator: { title: '你不是经营者', hint: '经营权可能已经转给别人。' },
  not_owner: { title: '这不是你的', hint: '噜噜、药水或悬赏属于别人。' },
  frozen: { title: '已被冻结', hint: '冻结期间暂停交易。' },
  not_listed: { title: '没在卖', hint: '等经营者上架以后再来。' },
  gacha_only: { title: '官方作品不直接卖', hint: '去扭蛋机试试。' },
  limit_reached: { title: '今天到上限了', hint: '明天零点以后再来。' },
  generator_not_connected: { title: '生成服务还没接上', hint: '暂时不能生成，额度不会扣。' },
  similar_exists: { title: '已经有很像的了', hint: '改一改颜色或配饰再试试。' },
  similar_check_failed: { title: '查重暂时没跑完', hint: '上游模型出错了，直接重试。' },
  backend_unavailable: { title: '生成机器连不上', hint: '先别开新的单，等机器恢复。' },
  image_backend_not_connected: { title: '生图机器连不上', hint: '新角色和改外观要先等生图恢复。' },
  generator_failed: { title: '生成没有成功', hint: '可以稍后再试。' },
  image_audit: { title: '这版画得不对', hint: '换一版再来。' },
  frame_off: { title: '生成的画面跑偏了', hint: '换种子重出一次还是不行，可以稍后再试。' },
  audit_unavailable: { title: '画面审核没跑完', hint: '上游模型出错了，可以重试审核。' },
  encoded_path: { title: '地址里有编码字符', hint: '去掉地址里的 %XX，用原字符重新打开。' },
  path_outside: { title: '文件指到任务目录外面', hint: '把目标复制回任务目录再操作。' },
  not_installed: { title: '还没装好', hint: '重新装一次。' },
  token_invalid: { title: '令牌无效或过期', hint: '点“改令牌”重新填一个。' },
  egress_blocked: { title: '出网被拦住了', hint: '把详情里的域名加进放行名单，或让对方换一个地址。' },
  connect_failed: { title: '连不上', hint: '检查地址和网络，再点重试。' },
  model_service_down: { title: '模型服务没响应', hint: '噜噜的模型网关暂时连不上，过一会儿点重试。' },
  upstream_error: { title: '对方报错', hint: '它的服务出了点问题，过一会儿再试。' },
  disconnected: { title: '已经断开', hint: '重新安装一次。' },
  key_invalid: { title: 'Key 无效或过期', hint: '换一个 key 再试。' },
  model_not_found: { title: '模型不存在', hint: '从列表里重选一个，或让服务商确认模型名。' },
}

export interface ErrorCopy {
  code: string
  title: string
  hint: string
  detail: string | undefined
}

export function describeError(error: unknown): ErrorCopy {
  if (error instanceof ApiError) {
    const category = typeof error.extra.category === 'string' ? error.extra.category : ''
    const copy = (category && COPY[category]) || COPY[error.code] || COPY.internal!
    const hint =
      ['invalid_input', 'quota_exceeded', 'similar_exists', 'backend_unavailable', 'image_backend_not_connected'].includes(error.code) && error.message
        ? error.message
        : copy.hint
    const detail = [error.status ? `HTTP ${error.status}` : null, error.code, error.message, error.detail]
      .filter(Boolean)
      .join(' · ')
    return { code: error.code, ...copy, hint, detail }
  }
  const message = error instanceof Error ? error.message : String(error)
  return { code: 'internal', ...COPY.internal!, detail: message }
}

export function describeCategory(category: string | undefined, message?: string): ErrorCopy {
  const copy = (category && COPY[category]) || COPY.internal!
  return { code: category ?? 'internal', ...copy, detail: message }
}
