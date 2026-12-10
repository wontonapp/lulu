/** Server notices carry a category; the public Chinese copy lives here. */
export function noticeText(notice: string | null | undefined, arg: string | null | undefined, fallback: string): string {
  let data: { period?: string; limit?: number; reset?: string; who?: string } = {}
  if (arg) {
    try {
      data = JSON.parse(arg) as typeof data
    } catch {
      // A plain argument is a name, not JSON.
    }
  }
  const who = data.who ?? (arg && data.reset === undefined ? arg : '噜噜')
  const period = data.period === 'hour' ? '这一小时' : data.period === 'week' ? '这周' : '今天'
  switch (notice) {
    case 'safety_stopped':
      return `${who} 触发了安全机制，已停止回复。`
    case 'safety_unavailable':
      return '这条没能做安全检查，先没回，可以再发一次。'
    case 'safety_ask':
      return `这个我先问一下 ${who}`
    case 'safety_restore':
      return `${who} 的安全机制已解除，恢复回复。`
    case 'stall_unknown':
      return '两只噜噜这一步判断不了有没有新内容，先停下；有人说话或再 @ 就继续。'
    case 'stall_repeat':
      return '两只噜噜没有新内容了，先停下；有人说话或再 @ 就继续。'
    case 'quota_pause':
      return `${who} 因为${period}的点数额度用完了（${data.limit ?? '?'} 点），先停了，${data.reset ?? ''}再继续。`
    default:
      return fallback
  }
}
