import { beforeEach, describe, expect, it, vi } from 'vitest'

import { bridgeUrl, createPageBridge, newNonce, type BridgeApi } from '../src/features/pages/bridge.js'
import type { PageCapabilities, PageViewer } from '../src/features/pages/data.js'

class FakeTarget extends EventTarget {
  sent: Record<string, unknown>[] = []

  postMessage = (message: Record<string, unknown>) => {
    this.sent.push(message)
  }
}

class FakeEvents {
  handlers = new Map<string, ((event: MessageEvent) => void)[]>()
  addEventListener = (type: string, handler: (event: MessageEvent) => void) => {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), handler])
  }
  emit(type: string, data: unknown) {
    for (const handler of this.handlers.get(type) ?? []) handler({ data: JSON.stringify(data) } as MessageEvent)
  }
  close = vi.fn()
}

let events: FakeEvents
beforeEach(() => {
  events = new FakeEvents()
  vi.stubGlobal('EventSource', class {
    addEventListener = events.addEventListener
    close = events.close
    onerror = null
  })
})

const CAPS: PageCapabilities = { db: true, user: true, userScopes: ['profile', 'email'], sample: true, artifact: true, artifactPublish: true, assets: true, assetsUpload: 'admin', downloads: true, permissions: true, comments: false, network: true, networkOrigins: ['https://api.example.com'] }
const VIEWER: PageViewer = { id: 'u1', level: 'owner', isOwner: true, canEdit: true }

function setup(overrides: Partial<BridgeApi> = {}, capabilities = CAPS, viewer = VIEWER) {
  const win = new FakeTarget()
  const frame = new FakeTarget()
  const api: BridgeApi = {
    db: {
      get: vi.fn(async () => ({ exists: false })),
      set: vi.fn(async () => undefined),
      add: vi.fn(async () => 'x/y'),
      remove: vi.fn(async () => undefined),
      query: vi.fn(async () => []),
      acquire: vi.fn(async () => ({ acquired: true })),
    },
    subscribe: vi.fn(async () => undefined),
    unsubscribe: vi.fn(async () => undefined),
    sample: vi.fn(async () => ({ text: '答', truncated: false })),
    sampleCancel: vi.fn(),
    sampleLimits: vi.fn(async () => ({ maxPromptBytes: 262144 })),
    profiles: vi.fn(async () => ({})),
    userSearch: vi.fn(async () => []),
    assetUpload: vi.fn(async () => ({ id: 'a', url: '/_blob/a' })),
    assetList: vi.fn(async () => ({ assets: [] })),
    assetRemove: vi.fn(async () => ({ deleted: true })),
    publish: vi.fn(async (_html: string, version: number) => ({ version: String(version + 1) })),
    saveDownload: vi.fn(async () => ({ status: 'saved' as const })),
    grant: vi.fn(async () => true),
    manage: vi.fn(),
    ...overrides,
  }
  const onArtifact = vi.fn()
  const stop = createPageBridge({
    window: win as unknown as Window,
    iframe: { contentWindow: frame } as unknown as HTMLIFrameElement,
    nonce: 'n1',
    pageId: 'p1',
    pageVersion: 2,
    declared: () => capabilities,
    viewer: () => viewer,
    me: () => ({ id: 'u1', name: '阿一' }),
    grants: () => [],
    onArtifact,
    api,
  })
  const send = (data: unknown, source: unknown = frame) => win.dispatchEvent(Object.assign(new Event('message'), { data, source }))
  return { win, frame, api, send, stop, onArtifact }
}

const tick = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve()
}

const last = (frame: FakeTarget) => frame.sent.at(-1) as Record<string, unknown>
const call = (send: (data: unknown) => void, cap: string, method: string, args: unknown = {}) =>
  send({ __claude: 1, nonce: 'n1', id: `${cap}-${method}`, op: 'call', cap, method, args })

describe('page bridge', () => {
  it('carries the nonce and version in the url', () => {
    const url = new URL(bridgeUrl('http://preview/p/1/g/x.html?a=1', 'n', 3, 'p1'))
    expect(url.searchParams.get('a')).toBe('1')
    expect(url.searchParams.get('__claude')).toBe('n')
    expect(url.searchParams.get('__claude_ver')).toBe('3')
    expect(url.searchParams.get('__claude_page')).toBe('p1')
  })

  it('answers use from the declaration only', async () => {
    const { send, frame, api } = setup()
    send({ __claude: 1, nonce: 'n1', id: '1', op: 'use', name: 'db' })
    await tick()
    expect(last(frame)).toMatchObject({ id: '1', ok: true })
    send({ __claude: 1, nonce: 'n1', id: '2', op: 'use', name: 'camera' })
    await tick()
    expect(last(frame)).toMatchObject({ id: '2', ok: false })
    expect(api.grant).not.toHaveBeenCalled()
  })

  const VIEW = { id: 'u2', level: 'interact' as const, isOwner: false, canEdit: false }

  it('loads sample without prompting, and prompts on the first call', async () => {
    const { send, frame, api } = setup({}, CAPS, VIEW)
    send({ __claude: 1, nonce: 'n1', id: '1', op: 'use', name: 'sample' })
    await tick()
    expect(api.grant).not.toHaveBeenCalled()
    expect(last(frame)).toMatchObject({ id: '1', ok: true })
    call(send, 'sample', 'limits')
    await tick()
    expect(api.grant).not.toHaveBeenCalled()
    send({ __claude: 1, nonce: 'n1', id: 'ask', op: 'sample', input: [{ role: 'user', content: 'hi' }] })
    await tick()
    expect(api.grant).toHaveBeenCalledWith('sample')
    expect(api.sample).toHaveBeenCalledWith(expect.any(String), [{ role: 'user', content: 'hi' }], undefined, undefined, expect.any(Function))
  })

  it('keeps the usage-limit reason on a rejected sample', async () => {
    const { send, frame } = setup({ sample: vi.fn(async () => { throw { code: 'rate_limited', reason: 'usage_limit', message: 'x' } }) }, CAPS, VIEW)
    send({ __claude: 1, nonce: 'n1', id: 'ask', op: 'sample', input: 'hi' })
    await tick()
    expect(last(frame)).toMatchObject({ ok: false, error: { code: 'rate_limited', reason: 'usage_limit' } })
  })

  it('rejects a sample call when the grant is denied', async () => {
    const { send, frame } = setup({ grant: vi.fn(async () => false) }, CAPS, VIEW)
    send({ __claude: 1, nonce: 'n1', id: 'ask', op: 'sample', input: 'hi' })
    await tick()
    expect(last(frame)).toMatchObject({ ok: false, error: { code: 'not_granted' } })
  })

  it('keeps ids away from a page that did not declare user', async () => {
    const { send, frame } = setup({}, { ...CAPS, user: false }, VIEW)
    send({ __claude: 1, nonce: 'n1', id: 'u', op: 'use', name: 'user' })
    await tick()
    expect(last(frame)).toMatchObject({ ok: true })
    call(send, 'user', 'id')
    await tick()
    expect(last(frame)).toMatchObject({ ok: true, value: null })
    call(send, 'user', 'me')
    await tick()
    expect((last(frame).value as { id: string | null }).id).toBeNull()
  })

  it('hands out artifact only when declared and publishable', async () => {
    const plain = setup({}, { ...CAPS, artifact: false }, VIEW)
    plain.send({ __claude: 1, nonce: 'n1', id: 'a', op: 'use', name: 'artifact' })
    await tick()
    expect(last(plain.frame)).toMatchObject({ ok: false })
    plain.stop()
    const blocked = setup({}, { ...CAPS, artifactPublish: false }, VIEW)
    blocked.send({ __claude: 1, nonce: 'n1', id: 'b', op: 'use', name: 'artifact' })
    await tick()
    expect(last(blocked.frame)).toMatchObject({ ok: true })
    call(blocked.send, 'artifact', 'publish', { html: '<!doctype html><html></html>', version: 1 })
    await tick()
    expect(last(blocked.frame)).toMatchObject({ ok: false, error: { code: 'not_granted' } })
    blocked.stop()
  })

  it('keeps assets away from viewers who cannot edit', async () => {
    const { send, frame } = setup({}, CAPS, { id: 'u2', level: 'interact', isOwner: false, canEdit: false })
    send({ __claude: 1, nonce: 'n1', id: '1', op: 'use', name: 'assets' })
    await tick()
    expect(last(frame)).toMatchObject({ ok: false })
  })

  it('ignores other windows and other nonces', async () => {
    const { send, frame } = setup()
    send({ __claude: 1, nonce: 'n1', id: '1', op: 'use', name: 'db' }, new FakeTarget())
    send({ __claude: 1, nonce: 'old', id: '2', op: 'use', name: 'db' })
    await tick()
    expect(frame.sent).toHaveLength(0)
  })

  it('forwards document writes', async () => {
    const { send, frame, api } = setup()
    call(send, 'db', 'set', { path: 'votes/a', data: { n: 1 } })
    await tick()
    expect(api.db.set).toHaveBeenCalledWith('votes/a', { n: 1 }, false)
    expect(last(frame)).toMatchObject({ ok: true })
  })

  it('subscribes after the stream is up and passes events on', async () => {
    const { send, frame, api } = setup()
    call(send, 'db', 'subscribe', { sub: 's1', kind: 'doc', path: 'votes/a', spec: null })
    await tick()
    expect(api.subscribe).not.toHaveBeenCalled()
    events.emit('hello', { stream: 'x' })
    await tick()
    expect(api.subscribe).toHaveBeenCalledWith('x', 's1', 'doc', 'votes/a', null)
    events.emit('db', { sub: 's1', kind: 'doc', path: 'votes/a', exists: true, data: { n: 1 } })
    expect(frame.sent.some((message) => message.event === 'db' && message.data)).toBe(true)
  })

  it('tells the shell to remint after a publish', async () => {
    const { send, frame, api, onArtifact } = setup()
    call(send, 'artifact', 'publish', { html: '<html></html>', version: 2 })
    await tick()
    expect(api.publish).toHaveBeenCalledWith('<html></html>', 2)
    expect(last(frame)).toMatchObject({ ok: true, value: { version: '3' } })
    events.emit('artifact', { version: 3 })
    expect(onArtifact).toHaveBeenCalled()
  })

  it('omits unavailable capabilities from the state map and requests askables', async () => {
    const { send, frame, api } = setup({}, CAPS, VIEW)
    call(send, 'permissions', 'state')
    await tick()
    const states = last(frame).value as Record<string, string>
    expect(states).toHaveProperty('sample')
    expect(states).not.toHaveProperty('camera')
    expect(states).not.toHaveProperty('comments')
    call(send, 'permissions', 'request')
    await tick()
    expect(api.grant).toHaveBeenCalledWith('sample')
    expect(api.grant).toHaveBeenCalledWith('network')
  })

  it('reports permission states from the declaration and grants', async () => {
    const { send, frame } = setup({}, CAPS, VIEW)
    call(send, 'permissions', 'state', { name: 'sample' })
    await tick()
    expect(last(frame)).toMatchObject({ ok: true, value: 'prompt' })
    call(send, 'permissions', 'state', { name: 'camera' })
    await tick()
    expect(last(frame)).toMatchObject({ ok: true, value: 'unavailable' })
  })

  it('reports assets by edit level', async () => {
    const { send, frame } = setup({}, CAPS, VIEW)
    call(send, 'permissions', 'state', { name: 'assets' })
    await tick()
    expect(last(frame)).toMatchObject({ ok: true, value: 'unavailable' })
    const undeclared = setup({}, { ...CAPS, artifact: false }, VIEW)
    call(undeclared.send, 'permissions', 'state', { name: 'artifact' })
    await tick()
    expect(last(undeclared.frame)).toMatchObject({ ok: true, value: 'unavailable' })
    undeclared.stop()
    const ownerContext = setup()
    call(ownerContext.send, 'permissions', 'state', { name: 'assets' })
    await tick()
    expect(last(ownerContext.frame)).toMatchObject({ ok: true, value: 'granted' })
  })

  it('keeps writes, sample and assets out of a read-only frame', async () => {
    const readOnly = setup({}, CAPS, VIEW)
    const win = new FakeTarget()
    const frame = new FakeTarget()
    const api = readOnly.api
    const onArtifact = vi.fn()
  const stop = createPageBridge({ window: win as unknown as Window, iframe: { contentWindow: frame } as unknown as HTMLIFrameElement, nonce: 'n1', pageId: 'p1', pageVersion: 1, declared: () => CAPS, viewer: () => VIEW, me: () => ({ id: 'u1', name: 'a' }), grants: () => [], readOnly: () => true, onArtifact: vi.fn(), api })
    const send = (data: unknown) => win.dispatchEvent(Object.assign(new Event('message'), { data, source: frame }))
    for (const name of ['sample', 'assets']) {
      send({ __claude: 1, nonce: 'n1', id: name, op: 'use', name })
      await tick()
      expect(last(frame)).toMatchObject({ ok: false })
    }
    call(send, 'db', 'set', { path: 'notes/a', data: {} })
    await tick()
    expect(last(frame)).toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    call(send, 'db', 'acquire', { path: 'notes/a', holder: 'h', data: { n: 1 } })
    await tick()
    expect(last(frame)).toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    expect(api.db.acquire).not.toHaveBeenCalled()
    call(send, 'user', 'canEdit')
    await tick()
    expect(last(frame)).toMatchObject({ ok: true, value: false })
    call(send, 'user', 'can', { capability: 'data.write' })
    await tick()
    expect(last(frame)).toMatchObject({ ok: true, value: false })
    call(send, 'assets', 'list')
    await tick()
    expect(last(frame)).toMatchObject({ ok: false, error: { code: 'not_granted' } })
    send({ __claude: 1, nonce: 'n1', id: 's', op: 'sample', input: 'x' })
    await tick()
    expect(last(frame)).toMatchObject({ ok: false, error: { code: 'not_granted' } })
    stop()
    readOnly.stop()
  })

  it('forwards download bytes and refuses unknown extensions', async () => {
    const { send, frame, api } = setup()
    call(send, 'downloads', 'save', { filename: 'a.png', kind: 'bytes', b64: 'aGk=' })
    await tick()
    expect(api.saveDownload).toHaveBeenCalledWith(expect.objectContaining({ filename: 'a.png', b64: 'aGk=' }))
    expect(last(frame)).toMatchObject({ ok: true })
    call(send, 'downloads', 'save', { filename: 'a.exe', kind: 'text', text: 'x' })
    await tick()
    expect(last(frame)).toMatchObject({ ok: false, error: { code: 'rejected_extension' } })
  })

  it('stops listening and closes the stream after teardown', async () => {
    const { send, frame, stop } = setup()
    stop()
    send({ __claude: 1, nonce: 'n1', id: '1', op: 'use', name: 'db' })
    await tick()
    expect(frame.sent).toHaveLength(0)
    expect(events.close).toHaveBeenCalled()
  })

  it('makes nonces', () => {
    expect(newNonce()).not.toBe(newNonce())
  })
})
