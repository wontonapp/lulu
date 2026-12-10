import { isApiError } from '@/lib/api'
import { describeError, type ErrorCopy } from '@/lib/errors'

/** What each contract code means on the bounty pages; anything else falls back to the shared wording. */
const COPY: Record<string, { title: string; hint: string }> = {
  not_owner: { title: '没有权限', hint: '这一步不归你做。' },
  not_taker: { title: '你还没接这一单', hint: '先接单，再交给噜噜或交付。' },
  forbidden: { title: '没有权限', hint: '这一步只有管理员能做。' },
  conflict: { title: '状态已经变了', hint: '这单可能已经结束、已经有人接单或者已经在介入。刷新看看最新情况。' },
  insufficient_credits: { title: '点数不够', hint: '赏金只能用可交易点数，先去赚一些或把赏金调低。' },
  too_large: { title: '文件太大', hint: '挑小一点的，或者少挑几件；总大小不能超过你剩下的存储空间。' },
  storage_unavailable: { title: '存储暂时用不了', hint: '这次没有交上去，也没有留下半份。过一会儿再试。' },
  upstream_error: { title: '网页版本没读出来', hint: '这个版本暂时读不了或预览生成失败，换一个版本或过一会儿再试。' },
  not_found: { title: '找不到这一项', hint: '它可能已经被清理，或者不属于你。' },
}

export function bountyError(error: unknown): ErrorCopy {
  const base = describeError(error)
  if (!isApiError(error)) return base
  const copy = COPY[error.code]
  if (copy) return { ...base, ...copy }
  return base
}
