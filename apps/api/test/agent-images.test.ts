import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildTools, runTurn, type TurnBudget, type TurnHooks } from '../src/agent.js'
import type { ApiConfig } from '../src/config.js'
import { ReadMemo } from '../src/read-memo.js'
import { imageMessage } from '../src/tool-images.js'
import type { ToolContext } from '../src/tools.js'

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const image = { label: 'shot', mime: 'image/jpeg', data: new Uint8Array([1]) }

type Reply = { call: string; args: Record<string, unknown> } | { text: string }
const closers: (() => Promise<void>)[] = []
const dirs: string[] = []

afterEach(async () => {
  for (const close of closers.splice(0)) await close()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

/** OpenAI-compatible gateway that replays one scripted reply per request. */
async function gateway(script: Reply[]): Promise<{ baseUrl: string; bodies: { messages: Record<string, unknown>[] }[] }> {
  let at = 0
  const bodies: { messages: Record<string, unknown>[] }[] = []
  const server = createServer((request, response) => {
    let raw = ''
    request.on('data', (chunk) => { raw += chunk })
    request.on('end', () => {
      bodies.push(JSON.parse(raw) as { messages: Record<string, unknown>[] })
      const reply = script[Math.min(at, script.length - 1)]!
      at += 1
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      const chunk = (delta: unknown, finish: string | null = null): string =>
        `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
      if ('call' in reply) {
        response.write(chunk({ tool_calls: [{ index: 0, id: `c${at}`, type: 'function', function: { name: reply.call, arguments: JSON.stringify(reply.args) } }] }))
        response.write(chunk({}, 'tool_calls'))
      } else {
        response.write(chunk({ content: reply.text }))
        response.write(chunk({}, 'stop'))
      }
      response.write('data: [DONE]\n\n')
      response.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  closers.push(async () => new Promise((resolve) => server.close(() => resolve())))
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, bodies }
}

function hooks(): TurnHooks {
  return {
    assistantStart: async () => 'm1',
    assistantToken: async () => undefined,
    assistantEnd: async () => undefined,
    reasoningToken: async () => undefined,
    reasoningEnd: async () => undefined,
    takePending: async () => [],
    isWaiting: () => false,
    setWaiting: () => undefined,
    isFinished: () => false,
    setFinished: () => undefined,
    signal: AbortSignal.timeout(10_000),
  }
}

function deps(baseUrl: string, maxSteps = 10) {
  return {
    config: {
      modelBaseUrl: baseUrl,
      modelApiKey: 'x',
      modelName: 'm',
      modelTimeoutMs: 10_000,
      modelMaxSteps: maxSteps,
      modelReasoning: false,
      modelMaxOutputTokens: 100,
    } as unknown as ApiConfig,
  }
}

function context(images: unknown[]): ToolContext {
  return {
    taskId: 't',
    userId: 'u',
    timezone: 'Asia/Shanghai',
    config: { toolTimeoutMs: 10_000 },
    paths: {
      resolveReal: async (_user: string, _task: string, target: string) => target,
      resolve: (_user: string, _task: string, target: string) => target,
      writeBuffer: async () => 0,
    },
    exec: { browserAction: async () => ({ png: PNG, url: 'http://x/' }) },
    preview: {},
    signal: new AbortController().signal,
    reads: new ReadMemo(),
    publish: async () => undefined,
    plan: { replace: async () => [], update: async () => undefined },
    ask: async () => undefined,
    remember: async () => undefined,
    finish: async () => undefined,
    seeImage: async () => true,
    onImage: (one: unknown) => images.push(one),
  } as unknown as ToolContext
}

const bodiesOf = (body: { messages: Record<string, unknown>[] }): string => JSON.stringify(body.messages)
const lastTool = (body: { messages: Record<string, unknown>[] }): Record<string, unknown> => {
  for (const message of [...body.messages].reverse()) {
    if (message.role !== 'tool') continue
    const once = JSON.parse(String(message.content)) as unknown
    const value = typeof once === 'string' ? JSON.parse(once) : once
    return value as Record<string, unknown>
  }
  return {}
}

describe('images a tool returns to the model', () => {
  it('strips the screenshot from the tool result and sends it after that result', async () => {
    const images: unknown[] = []
    const fake = await gateway([{ call: 'browser_screenshot', args: {} }, { text: '好' }])
    const tools = buildTools(context(images), async () => undefined, AbortSignal.timeout(10_000))
    await runTurn({ deps: deps(fake.baseUrl), taskId: 't', history: [], prompt: 'hi', tools, hooks: hooks(), images: images as never })
    const pictures = (body: { messages: Record<string, unknown>[] }): number =>
      body.messages.filter((row) => Array.isArray(row.content) && row.content.some((part: { type?: string }) => part.type === 'image_url')).length
    expect(bodiesOf(fake.bodies[0]!).includes('image_url')).toBe(false)
    expect(pictures(fake.bodies[1]!)).toBe(1)
    expect(String(lastTool(fake.bodies[1]!).text)).not.toContain('base64')
  })

  it('keeps a steering message after the tool result and puts the image behind it', async () => {
    const images: unknown[] = []
    const fake = await gateway([{ call: 'browser_screenshot', args: {} }, { text: '好' }])
    const tools = buildTools(context(images), async () => undefined, AbortSignal.timeout(10_000))
    const first = { role: 'user' as const, content: '第一句' }
    const second = { role: 'user' as const, content: '第二句' }
    await runTurn({
      deps: deps(fake.baseUrl),
      taskId: 't',
      history: [
        { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'old', toolName: 'noop', input: {} }] },
        { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'old', toolName: 'noop', output: { type: 'text', value: 'ok' } }] },
        { role: 'user', content: first.content },
        { role: 'user', content: second.content },
      ] as never,
      prompt: 'hi',
      tools,
      hooks: hooks(),
      images: images as never,
    })
    const sent = fake.bodies[1]!.messages
    const firstAt = sent.findIndex((row) => row.content === first.content)
    const secondAt = sent.findIndex((row) => row.content === second.content)
    expect(firstAt).toBeGreaterThan(0)
    expect(secondAt).toBe(firstAt + 1)
    expect(sent.findIndex((row) => Array.isArray(row.content) && row.content.some((part: { type?: string }) => part.type === 'image_url'))).toBeGreaterThan(secondAt)
  })

  it('replaces all but the newest two of five images with one line', async () => {
    const images: unknown[] = []
    const history = [1, 2, 3, 4].map((n) => imageMessage({ ...image, label: String(n) }))
    const fake = await gateway([{ call: 'browser_screenshot', args: {} }, { text: '好' }])
    const tools = buildTools(context(images), async () => undefined, AbortSignal.timeout(10_000))
    await runTurn({ deps: deps(fake.baseUrl), taskId: 't', history, prompt: 'hi', tools, hooks: hooks(), images: images as never })
    const sent = fake.bodies[1]!
    expect(sent.messages.filter((row) => Array.isArray(row.content) && row.content.some((part: { type?: string }) => part.type === 'image_url'))).toHaveLength(2)
    expect(sent.messages.filter((row) => typeof row.content === 'string' && row.content.startsWith('已看过的图片'))).toHaveLength(3)
  })

  it('warns once when 20 steps remain, not on step zero', async () => {
    const images: unknown[] = []
    const fake = await gateway([...Array.from({ length: 5 }, () => ({ call: 'browser_screenshot', args: {} })), { text: '好' }])
    const tools = buildTools(context(images), async () => undefined, AbortSignal.timeout(10_000))
    await runTurn({ deps: deps(fake.baseUrl, 24), taskId: 't', history: [], prompt: 'hi', tools, hooks: hooks(), images: images as never })
    const notices = (body: { messages: Record<string, unknown>[] }): number =>
      body.messages.filter((row) => row.role === 'user' && typeof row.content === 'string' && row.content.includes('20') && !row.content.includes('.jpg')).length
    expect(fake.bodies[0]!.messages.length).toBeGreaterThan(0)
    expect(notices(fake.bodies[0]!)).toBe(0)
    expect(notices(fake.bodies[4]!)).toBe(1)
    expect(notices(fake.bodies[5]!)).toBe(1)
  })

  it('keeps a reread on the memo until history is folded, then clears it', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'agent-images-'))
    dirs.push(dir)
    const file = path.join(dir, 'note.txt')
    await writeFile(file, 'hello\nworld\n')
    const images: unknown[] = []
    const fake = await gateway([
      { call: 'browser_screenshot', args: {} },
      { call: 'file_read', args: { path: file } },
      { call: 'file_read', args: { path: file } },
      { call: 'file_read', args: { path: file } },
      { call: 'file_read', args: { path: file } },
      { text: '好' },
    ])
    const ctx = context(images)
    const tools = buildTools(ctx, async () => undefined, AbortSignal.timeout(10_000))
    const clear = vi.fn(() => ctx.reads?.clear())
    const onShrink = vi.fn(() => clear())
    let shrinks = 0
    let didFold = false
    const budget: TurnBudget = {
      shrink: async (messages, pending) => {
        shrinks += 1
        const reads = messages.filter((row) => row.role === 'tool' && JSON.stringify(row.content).includes(file)).length
        const folded = reads >= 2 && !didFold
        if (folded) didFold = true
        return { messages: [...messages, ...pending], folded }
      },
    }
    await runTurn({ deps: deps(fake.baseUrl), taskId: 't', history: [], prompt: 'hi', tools, hooks: hooks(), images: images as never, budget, onShrink })
    expect(lastTool(fake.bodies[3]!).unchanged).toBe(true)
    expect(onShrink).toHaveBeenCalledTimes(1)
    expect(lastTool(fake.bodies[4]!).unchanged).toBeUndefined()
    expect(lastTool(fake.bodies[4]!).text).toContain('world')
    expect(lastTool(fake.bodies[5]!).unchanged).toBe(true)
    expect(shrinks).toBe(6)
  })
})
