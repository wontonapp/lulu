import { describe, expect, it } from 'vitest'

import { WechatNotify } from '../src/wechat/notify.js'
import type { LinkRow } from '../src/wechat/types.js'

function host(): { notify: WechatNotify; sent: string[] } {
  const sent: string[] = []
  const notify = new WechatNotify({
    link: (userId) => ({ user_id: userId, status: 'active', notify: 1, notify_agent: 1 }) as LinkRow,
    notice: (userId: string) => {
      sent.push(userId)
    },
  })
  return { notify, sent }
}

describe('wechat notify', () => {
  it('keeps the same heartbeat text for two users', async () => {
    const { notify, sent } = host()
    notify.notify('u1', 'main', 'agent_check', '噜噜', '同一句', 'same-hash')
    notify.notify('u2', 'main', 'agent_check', '噜噜', '同一句', 'same-hash')
    await Promise.resolve()
    expect(sent).toEqual(['u1', 'u2'])
  })
})
