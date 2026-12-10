import { describe, expect, it } from 'vitest'

import { WechatWorkers, type WorkerHost } from '../src/wechat/worker.js'

function host(onMessage: () => void): WorkerHost {
  const link = {
    user_id: 'u1',
    ilink_user_id: 'owner',
    ilink_bot_id: 'bot',
    base_url: 'http://fake',
    token_iv: '',
    token_tag: '',
    token_ciphertext: '',
    token_hint: '',
    context_token: 'ctx',
    sync_buf: null,
    status: 'active',
  }
  return {
    db: {
      open: true,
      raw: { prepare: () => ({ run: () => ({ changes: 1 }), get: () => undefined }) },
      user: () => ({ id: 'u1', username: 'alice', display_name: 'alice', role: 'member', disabled: 0 }),
      ensureMainTask: () => ({ id: 'main' }),
    },
    stagingRoot: '/tmp',
    mediaLoopback: true,
    row: () => link,
    token: () => 'token',
    apiFor: () => ({
      notifyStart: async () => undefined,
      notifyStop: async () => undefined,
      getUpdates: async () => ({
        msgs: [{ message_id: 1, message_type: 1, from_user_id: 'owner', item_list: [{ type: 1, text_item: { text: 'hi' } }] }],
        get_updates_buf: 'c1',
      }),
    }),
    tasks: () => ({
      message: () => {
        onMessage()
        return new Promise<void>(() => undefined)
      },
    }),
    send: async () => undefined,
    saveContext: () => undefined,
    voice: () => ({}) as never,
    note: () => undefined,
    setError: () => undefined,
    clearError: () => undefined,
    stopped: () => false,
  } as unknown as WorkerHost
}

describe('wechat worker stop', () => {
  it('detaches a run after the grace timeout so a second stop returns at once', async () => {
    let entered!: () => void
    const seen = new Promise<void>((resolve) => {
      entered = resolve
    })
    const workers = new WechatWorkers(host(entered))
    await workers.start('u1')
    await seen
    const first = Date.now()
    await workers.stop('u1')
    expect(Date.now() - first).toBeGreaterThan(4_500)
    const second = Date.now()
    await workers.stop('u1')
    expect(Date.now() - second).toBeLessThan(500)
    await workers.stopAll()
  }, 15_000)
})
