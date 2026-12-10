import { describe, expect, it } from 'vitest'

import { WechatNotify } from '../src/wechat/notify.js'
import type { LinkRow } from '../src/wechat/types.js'

function host(): { notify: WechatNotify; sent: string[]; texts: string[] } {
  const sent: string[] = []
  const texts: string[] = []
  const notify = new WechatNotify({
    link: (userId) => ({ user_id: userId, status: 'active', notify: 1, notify_agent: 1 }) as LinkRow,
    notice: (userId: string, _taskId: string | null, _id: string, text: string) => {
      sent.push(userId)
      texts.push(text)
    },
  })
  return { notify, sent, texts }
}

describe('wechat notify', () => {
  it('keeps the same heartbeat text for two users', async () => {
    const { notify, sent } = host()
    notify.notify('u1', 'main', 'agent_check', '噜噜', '同一句', 'same-hash')
    notify.notify('u2', 'main', 'agent_check', '噜噜', '同一句', 'same-hash')
    await Promise.resolve()
    expect(sent).toEqual(['u1', 'u2'])
  })

  it('sends a heartbeat line once when the title is its first line', async () => {
    const { notify, texts } = host()
    notify.notify('u1', 'main', 'agent_check', '周报卡了一下', '周报卡了一下，要重跑吗？', 'k1')
    notify.notify('u2', 'main', 'agent_check', '周报卡了一下', '周报卡了一下，要重跑吗？', 'k2')
    await Promise.resolve()
    expect(texts).toEqual(['周报卡了一下，要重跑吗？', '周报卡了一下，要重跑吗？'])
  })

  it('still sends a distinct title and body once when the title was truncated', async () => {
    const { notify, texts } = host()
    const body = `${'长'.repeat(60)}，说完了一整句。`
    notify.notify('u1', 'main', 'agent_check', `${'长'.repeat(47)}…`, body, 'k1')
    await Promise.resolve()
    expect(texts).toEqual([body])
  })
})
