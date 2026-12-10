import { ApiError } from './api'

/** Plain-language copy per error category; the API gives the category. */
const COPY: Record<string, { title: string; hint: string }> = {
  unauthorized: { title: '登录已过期', hint: '重新登录后接着做，打过的话和传过的文件都还在。' },
  forbidden: { title: '没有权限', hint: '这项操作只有管理员或有写权限的成员能做。' },
  read_only: { title: '你在这个项目里是仅查看成员', hint: '让项目创建者把你改成可编辑，或者用你自己的对话。' },
  rate_limited: { title: '试得太频繁了', hint: '等提示的秒数再试；密码忘了先联系管理员。' },
  account_disabled: { title: '账号已停用', hint: '联系管理员重新启用。' },
  invalid_input: { title: '输入有误', hint: '检查一下内容再试。' },
  not_found: { title: '找不到了', hint: '它可能已被删除，或者不属于你。' },
  conflict: { title: '状态已经变了', hint: '刷新一下再试。' },
  limit_exceeded: { title: '加得太多了', hint: '先删掉一条不用的规则再加。' },
  not_ready: { title: '变身还没准备好', hint: '让当前噜噜先喝下这瓶药水，或稍等生成完。' },
  quota_exceeded: { title: '用量到上限了', hint: '调高上限可以马上继续，或者等恢复。' },
  model_unavailable: { title: '服务暂时连不上', hint: '网络或服务出了点问题。点“接着做”再试一次，不用重打。' },
  sandbox_unavailable: { title: '噜噜的电脑没打开', hint: '稍等半分钟，再点“接着做”。' },
  preview_not_published: { title: '预览还没发布', hint: '先发布网页预览，再打开返回的地址。' },
  target_unreachable: { title: '地址连不上', hint: '确认服务在跑，或者换一个噜噜的电脑里能访问的地址。' },
  upstream_unavailable: { title: '外部服务不可用', hint: '搜索或网页服务没响应，过一会儿点“接着做”。' },
  upstream_timeout: { title: '模型太久没回话，先停下', hint: '点“接着做”会接着往下做，已经上传的文件都还在。' },
  tool_timeout: { title: '这一步太久了，先停下', hint: '点“接着做”会换个做法接着来。' },
  blocked_address: { title: '这个地址在内网，出于安全不能访问', hint: '去掉内网地址，或者让管理员把网段加进抓取放行表。' },
  step_limit: { title: '这次做得太久了，先停下', hint: '已经做的都留着。点“接着做”从半路继续，或“重来一次”从头做。' },
  tool_failed: { title: '有一步没做成，先停下了', hint: '点“接着做”换个做法再试，已经上传的文件都还在。' },
  internal: { title: '出了点问题，先停下了', hint: '点“接着做”再试；一直这样请告诉管理员。' },
  network: { title: '网络断开了', hint: '网络好了会自动刷新；点重试现在也可以。' },
  timeout: { title: '服务没有响应', hint: '服务可能正忙，过一会儿点“接着做”。' },
  api_down: { title: '服务器正在更新', hint: '稍等几秒，它会自动回来，页面不用刷新。' },
  not_wired: { title: '这项功能还在开发中', hint: '过几天再来看看。' },
  bad_response: { title: '服务返回了看不懂的内容', hint: '稍后重试；一直这样请告诉管理员。' },
  cross_site: { title: '这次请求来源不对', hint: '刷新页面再试；一直这样请告诉管理员。' },
  cookie_conflict: { title: '浏览器登录状态冲突', hint: '重新登录一次即可恢复。' },
  bad_ticket: { title: '直连凭证已过期', hint: '刷新一下页面即可恢复。' },
  bad_scope: { title: '地址格式不对', hint: '请检查后重试。' },
  starter_taken: { title: '已经选过噜噜了', hint: '每只噜噜只能选一只当第一只。' },
  already_claimed: { title: '已经领过了', hint: '明天刷新以后再来。' },
  not_eligible: { title: '条件还没满足', hint: '按提示做完再来领。' },
  activity_ended: { title: '活动结束了', hint: '看看还有没有别的活动。' },
  insufficient_credits: { title: '点数不够', hint: '开扭蛋和设计都先扣不可交易点数，不够才是可交易点数；去活动页做任务领点数。' },
  sold_out: { title: '已经卖完了', hint: '份数被买走了，看看别的。' },
  not_operator: { title: '这件作品现在不归你管', hint: '可能已经转给别人了。' },
  not_owner: { title: '这不是你的', hint: '噜噜或药水属于别人。' },
  frozen: { title: '已被冻结', hint: '冻结期间暂停交易。' },
  not_listed: { title: '没在卖', hint: '等别人上架以后再来。' },
  gacha_only: { title: '官方作品不直接卖', hint: '去扭蛋机试试。' },
  limit_reached: { title: '今天到上限了', hint: '明天零点以后再来。' },
  generator_not_connected: { title: '生成服务还没接上', hint: '暂时不能生成，点数不会扣。' },
  similar_check_failed: { title: '查重暂时没跑完', hint: '查重服务出了点问题，直接重试。' },
  backend_unavailable: { title: '生成机器连不上', hint: '先别开新的单，等机器恢复。' },
  image_backend_not_connected: { title: '生图机器连不上', hint: '新角色和改外观要先等生图恢复。' },
  generator_failed: { title: '生成没有成功', hint: '可以稍后再试。' },
  image_audit: { title: '这版画得不对', hint: '换一版再来。' },
  frame_off: { title: '生成的画面跑偏了', hint: '重新生成一次也不行，可以稍后再试。' },
  audit_unavailable: { title: '审核服务出了点问题', hint: '可以重试审核。' },
  encoded_path: { title: '地址里有特殊字符', hint: '换成普通字符再打开。' },
  path_outside: { title: '文件指到文件夹外面', hint: '把目标复制回文件夹再操作。' },
  not_installed: { title: '还没装好', hint: '重新装一次。' },
  token_invalid: { title: '令牌无效或过期', hint: '点“改令牌”重新填一个。' },
  oauth_expired: { title: '授权过期', hint: '重新点一次授权。' },
  scope_missing: { title: '权限不够', hint: '去平台给应用多开这项权限。' },
  egress_blocked: { title: '出网被拦住了', hint: '把详情里的域名加进放行名单，或让对方换一个地址。' },
  connect_failed: { title: '连不上', hint: '检查地址和网络，再点重试。' },
  repo_missing: { title: '仓库不存在或没公开', hint: '确认地址拼对；私有仓库要先公开。' },
  permission_denied: { title: '没有权限读这个技能', hint: '检查技能的访问权限，再点重试。' },
  connector_missing: { title: '这个技能关着或已经卸载了', hint: '去打开它，或者换一个技能。' },
  skill_empty: { title: '这个技能里没有可提炼的话', hint: '换一个技能试试，或者让作者补上说话的要求。' },
  no_skill: { title: '这里没有技能', hint: '选仓库或包含 SKILL.md 的技能目录。' },
  model_service_down: { title: '噜噜暂时连不上服务', hint: '过一会儿点重试。' },
  upstream_error: { title: '对方报错', hint: '它的服务出了点问题，过一会儿再试。' },
  disconnected: { title: '已经断开', hint: '重新安装一次。' },
  key_invalid: { title: '密钥无效或已过期', hint: '换一个密钥再试。' },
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
      ['invalid_input', 'quota_exceeded', 'limit_exceeded', 'not_ready', 'similar_exists', 'backend_unavailable', 'image_backend_not_connected'].includes(error.code) && error.message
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
