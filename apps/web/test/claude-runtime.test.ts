import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'

const source = await readFile(new URL('../../../deploy/claude/claude.js', import.meta.url), 'utf8')

interface Sent {
  op: string
  [key: string]: unknown
}

/** A framed preview whose shell answers by hand; enough DOM for the runtime. */
function harness(handle: (message: Sent, answer: (body: Record<string, unknown>) => void) => void) {
  const sent: Sent[] = []
  const listeners: ((event: { source: unknown; data: unknown }) => void)[] = []
  const reply = (message: Sent, body: Record<string, unknown> = {}) => {
    for (const listener of listeners) listener({ source: parent, data: { __claude: 1, nonce: 'n', id: message.id, ok: true, ...body } })
  }
  const parent = {
    postMessage(message: Sent) {
      sent.push(message)
      handle(message, (first: Sent | Record<string, unknown>, second?: Record<string, unknown>) => (second ? reply(first as Sent, second) : reply(message, first)))
    },
  }
  const win: Record<string, unknown> = {
    parent,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    crypto: globalThis.crypto,
    Blob,
    ArrayBuffer,
    Uint8Array,
    TextDecoder,
    URL,
    URLSearchParams,
    btoa,
    location: { search: '?__claude=n', href: 'http://preview.local/p/x/index.html' },
    addEventListener: (type: string, listener: (event: { source: unknown; data: unknown }) => void) => {
      if (type === 'message') listeners.push(listener)
    },
    document: { referrer: 'http://app.local/' },
  }
  win.window = win
  vm.runInNewContext(source, win)
  return { claude: win.claude as { use(name: string): Promise<Record<string, (...args: unknown[]) => Promise<unknown>> | null> }, sent, reply }
}

const shell = (message: Sent, reply: (body: Record<string, unknown>) => void): void => {
  const answer = (body: Record<string, unknown>) => reply(body)
  if (message.op === 'use') return answer({ value: {} })
  if (message.op === 'call' && message.cap === 'assets' && message.method === 'upload') return answer({ value: { id: 'x', url: '/_blob/x', sizeBytes: 1, contentType: 'image/png' } })
  if (message.op === 'call' && message.cap === 'downloads') return answer({ value: { status: 'saved' } })
  if (message.op === 'sample') {
    answer({ event: 'progress', text: '答', delta: '答' })
    setTimeout(() => answer({ value: { text: '答', truncated: false, modelTierApplied: 'default' } }), 0)
    return
  }
  answer({ value: null })
}

describe('page runtime', () => {
  it('keeps the relative asset url the shell returned', async () => {
    const { claude } = harness(shell)
    const assets = await claude.use('assets') as unknown as { upload(blob: Blob): Promise<{ url: string }> }
    const result = await assets.upload(new Blob([new Uint8Array([1])], { type: 'image/png' })) as { url: string }
    expect(result.url).toBe('/_blob/x')
  })

  it('sends binary download data as base64, not as broken text', async () => {
    const { claude, sent } = harness(shell)
    const downloads = await claude.use('downloads') as unknown as { save(file: unknown): Promise<unknown> }
    await downloads.save({ filename: 'a.png', data: new Uint8Array([0, 255]) })
    const call = sent.find((message) => message.op === 'call' && message.cap === 'downloads')
    expect(call?.args).toMatchObject({ kind: 'bytes', b64: 'AP8=' })
  })

  it('passes a turn array through and streams text', async () => {
    const { claude, sent } = harness(shell)
    const sample = await claude.use('sample') as unknown as ((input: unknown, options?: unknown) => Promise<{ text: string }>) & { json: (input: unknown) => Promise<unknown> }
    const texts: string[] = []
    const answer = await sample([{ role: 'user', content: 'hi' }], { onText: (update: { text: string }) => texts.push(update.text) })
    expect(answer.text).toBe('答')
    expect(texts).toEqual(['答'])
    expect(sent.find((message) => message.op === 'sample')?.input).toEqual([{ role: 'user', content: 'hi' }])
  })

  it('forwards user helpers and doc.acquire', async () => {
    const calls: Sent[] = []
    const { claude } = harness((message, answer) => {
      if (message.op === 'use') return answer({ value: {} })
      if (message.op === 'call') {
        calls.push(message)
        if (message.method === 'profiles') return answer({ value: { u2: { id: 'u2', name: 'B' } } })
        if (message.method === 'acquire') return answer({ value: { acquired: true, version: 1, holder: 'h' } })
        return answer({ value: null })
      }
      answer({ value: null })
    })
    const user = await claude.use('user') as unknown as { profiles(ids: string[]): Promise<Record<string, { name: string }>>; can(name: string): Promise<boolean | null> }
    const db = await claude.use('db') as unknown as { doc(path: string): { acquire(options: unknown): Promise<{ acquired: boolean }> } }
    expect((await user.profiles(['u2'])).u2?.name).toBe('B')
    expect(await db.doc('notes/a').acquire({ holder: 'h' })).toMatchObject({ acquired: true })
    expect(calls.find((call) => call.method === 'acquire')?.args).toMatchObject({ path: 'notes/a' })
  })

  it('rejects a truncated json answer', async () => {
    const sampleMessages: Sent[] = []
    const { claude, reply } = harness((message, answer) => {
      if (message.op === 'use') return answer({ value: {} })
      if (message.op === 'sample') return sampleMessages.push(message)
      answer({ value: null })
    })
    const sample = await claude.use('sample') as unknown as { json: (input: unknown) => Promise<unknown> }
    const pending = sample.json('x')
    await Promise.resolve()
    const message = sampleMessages[0]!
    reply(message, { value: { text: '{"a":', truncated: true, modelTierApplied: 'default' } })
    await expect(pending).rejects.toMatchObject({ code: 'invalid_json', text: '{"a":' })
  })

  it('extracts one json value from surrounding prose', async () => {
    const sampleMessages: Sent[] = []
    const { claude, reply } = harness((message, answer) => {
      if (message.op === 'use') return answer({ value: {} })
      if (message.op === 'sample') return sampleMessages.push(message)
      answer({ value: null })
    })
    const sample = await claude.use('sample') as unknown as { json: (input: unknown) => Promise<unknown> }
    const pending = sample.json('x')
    await Promise.resolve()
    reply(sampleMessages[0]!, { value: { text: '结果是 {"a": 1} 这样', truncated: false, modelTierApplied: 'default' } })
    await expect(pending).resolves.toEqual({ a: 1 })
  })
})
