import { describe, expect, it, vi } from 'vitest'

import { bridgeUrl, createPageBridge, newNonce, type BridgeApi } from '../src/features/pages/bridge.js'

class FakeTarget extends EventTarget {
  sent: Record<string, unknown>[] = []
  #waiters: (() => void)[] = []

  postMessage = (message: Record<string, unknown>) => {
    this.sent.push(message)
    this.#waiters.shift()?.()
  }

  async next(): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>()
    this.#waiters.push(resolve)
    return promise
  }
}

function setup(overrides: Partial<BridgeApi> = {}, declared = { storage: true, model: true, network: true }) {
  const win = new FakeTarget()
  const frame = new FakeTarget()
  const api: BridgeApi = {
    kv: {
      get: vi.fn(async () => null),
      set: vi.fn(async () => {}),
      delete: vi.fn(async () => {}),
      list: vi.fn(async () => []),
    },
    model: vi.fn(async () => '答'),
    hasGrant: vi.fn(() => false),
    askGrant: vi.fn(async () => true),
    ...overrides,
  }
  const stop = createPageBridge({
    window: win as unknown as Window,
    iframe: { contentWindow: frame } as unknown as HTMLIFrameElement,
    nonce: 'n1',
    declared,
    api,
  })
  const send = (data: unknown, source: unknown = frame) => win.dispatchEvent(Object.assign(new Event('message'), { data, source }))
  return { win, frame, api, send, stop }
}

const tick = async () => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve()
}

describe('page bridge', () => {
  it('buffers a nonce into the url', () => {
    expect(bridgeUrl('http://preview/p/1/g/x.html?a=1', 'n')).toMatch(/\?a=1&__zing=n$/)
  })

  it('answers use from the manifest only', async () => {
    const { send, frame } = setup()
    send({ __zing: 1, nonce: 'n1', id: '1', op: 'use', name: 'model' })
    await tick()
    expect(frame.sent.at(-1)).toMatchObject({ id: '1', ok: true })
    send({ __zing: 1, nonce: 'n1', id: '2', op: 'use', name: 'webcam' })
    await tick()
    expect(frame.sent.at(-1)).toMatchObject({ id: '2', ok: false })
  })

  it('ignores other windows and other nonces', async () => {
    const { send, frame } = setup()
    send({ __zing: 1, nonce: 'n1', id: '1', op: 'use', name: 'model' }, new FakeTarget())
    send({ __zing: 1, nonce: 'old', id: '2', op: 'use', name: 'model' })
    await tick()
    expect(frame.sent).toHaveLength(0)
  })

  it('asks for a grant once, then retries the write', async () => {
    const set = vi.fn().mockRejectedValueOnce(Object.assign(new Error('先同意'), { code: 'not_granted' })).mockResolvedValue(undefined)
    const { send, frame, api } = setup({ kv: { get: vi.fn(), set, delete: vi.fn(), list: vi.fn() } })
    send({ __zing: 1, nonce: 'n1', id: '1', op: 'kv', method: 'set', scope: 'shared', key: 'k', value: 1 })
    await frame.next()
    expect(api.askGrant).toHaveBeenCalledWith('storage:shared')
    expect(frame.sent.at(-1)).toMatchObject({ ok: true })
    expect(set).toHaveBeenCalledTimes(2)
  })

  it('reports a denial before touching the API', async () => {
    const set = vi.fn().mockRejectedValue(Object.assign(new Error('先同意'), { code: 'not_granted' }))
    const { send, frame } = setup({ kv: { get: vi.fn(), set, delete: vi.fn(), list: vi.fn() }, askGrant: vi.fn(async () => false) })
    send({ __zing: 1, nonce: 'n1', id: '1', op: 'kv', method: 'set', scope: 'shared', key: 'k', value: 1 })
    await frame.next()
    expect(frame.sent.at(-1)).toMatchObject({ ok: false, error: { code: 'denied' } })
    expect(set).not.toHaveBeenCalled()
  })


  it('does not ask again when the grant is already there', async () => {
    const { send, frame, api } = setup()
    vi.mocked(api.hasGrant).mockReturnValue(true)
    send({ __zing: 1, nonce: 'n1', id: '1', op: 'kv', method: 'set', scope: 'shared', key: 'k', value: 1 })
    await frame.next()
    expect(api.askGrant).not.toHaveBeenCalled()
    expect(frame.sent.at(-1)).toMatchObject({ ok: true })
  })

  it('never prompts for mine', async () => {
    const { send, frame, api } = setup()
    send({ __zing: 1, nonce: 'n1', id: '1', op: 'kv', method: 'set', scope: 'mine', key: 'k', value: 1 })
    await frame.next()
    expect(api.askGrant).not.toHaveBeenCalled()
    expect(frame.sent.at(-1)).toMatchObject({ ok: true })
  })

  it('wraps model answers and grants', async () => {
    const { send, frame, api } = setup()
    send({ __zing: 1, nonce: 'n1', id: '1', op: 'model', input: '你好' })
    await frame.next()
    expect(api.model).toHaveBeenCalledWith('你好', undefined)
    expect(frame.sent.at(-1)).toMatchObject({ ok: true, value: { text: '答' } })
  })

  it('stops listening after teardown', async () => {
    const { send, frame, stop } = setup()
    stop()
    send({ __zing: 1, nonce: 'n1', id: '1', op: 'use', name: 'model' })
    await tick()
    expect(frame.sent).toHaveLength(0)
  })

  it('makes nonces', () => {
    expect(newNonce()).not.toBe(newNonce())
  })
})
