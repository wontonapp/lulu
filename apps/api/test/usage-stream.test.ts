import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { tool } from 'ai'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { runTurn, type TurnHooks } from '../src/agent.js'
import type { ApiConfig } from '../src/config.js'

const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

async function fakeGateway(usage: boolean): Promise<{ baseUrl: string; bodies: Record<string, unknown>[] }> {
  const bodies: Record<string, unknown>[] = []
  const server = createServer((request, response) => {
    let raw = ''
    request.on('data', (chunk) => { raw += chunk })
    request.on('end', () => {
      bodies.push(JSON.parse(raw) as Record<string, unknown>)
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: { content: '好' }, finish_reason: null }] })}\n\n`)
      response.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`)
      if (usage) {
        response.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [], usage: { prompt_tokens: 41, completion_tokens: 7, total_tokens: 48, prompt_tokens_details: { cached_tokens: 3 } } })}\n\n`)
      }
      response.write('data: [DONE]\n\n')
      response.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  closers.push(async () => new Promise((resolve) => server.close(() => resolve())))
  const port = (server.address() as AddressInfo).port
  return { baseUrl: `http://127.0.0.1:${port}/v1`, bodies }
}

function hooks(): TurnHooks {
  let text = ''
  return {
    assistantStart: async () => 'm1',
    assistantToken: async (delta) => { text += delta },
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

function deps(baseUrl: string) {
  return {
    config: {
      modelBaseUrl: baseUrl,
      modelApiKey: 'x',
      modelName: 'm',
      modelTimeoutMs: 10_000,
      modelMaxSteps: 3,
      modelReasoning: false,
      modelMaxOutputTokens: 100,
    } as unknown as ApiConfig,
  }
}

async function toolGateway(): Promise<{ baseUrl: string }> {
  let calls = 0
  const server = createServer((request, response) => {
    request.on('data', () => undefined)
    request.on('end', () => {
      calls += 1
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      if (calls === 1) {
        response.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'echo', arguments: '{"x":"a"}' } }] }, finish_reason: null }] })}\n\n`)
        response.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 30, completion_tokens: 4, total_tokens: 34 } })}\n\n`)
      } else {
        response.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: { content: '好' }, finish_reason: null }] })}\n\n`)
        response.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 50, completion_tokens: 9, total_tokens: 59 } })}\n\n`)
      }
      response.write('data: [DONE]\n\n')
      response.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  closers.push(async () => new Promise((resolve) => server.close(() => resolve())))
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` }
}

describe('stream usage', () => {
  it('sums every step of one turn', async () => {
    const gateway = await toolGateway()
    const tools = { echo: tool({ description: 'echo', inputSchema: z.object({ x: z.string() }), execute: async () => 'ok' }) }
    const result = await runTurn({ deps: deps(gateway.baseUrl), taskId: 't', history: [], prompt: '你好', tools, hooks: hooks() })
    expect(result.usage).toEqual({ inputTokens: 80, outputTokens: 13, cachedInputTokens: 0 })
    expect(result.usageReported).toBe(true)
  })

  it('asks the gateway for usage and records the reported numbers', async () => {
    const gateway = await fakeGateway(true)
    const result = await runTurn({ deps: deps(gateway.baseUrl), taskId: 't', history: [], prompt: '你好', tools: {}, hooks: hooks() })
    expect(gateway.bodies[0]?.stream_options).toEqual({ include_usage: true })
    expect(result.usageReported).toBe(true)
    expect(result.usage).toEqual({ inputTokens: 41, outputTokens: 7, cachedInputTokens: 3 })
  })

  it('marks a gateway that never reports usage', async () => {
    const gateway = await fakeGateway(false)
    const result = await runTurn({ deps: deps(gateway.baseUrl), taskId: 't', history: [], prompt: '你好', tools: {}, hooks: hooks() })
    expect(result.usageReported).toBe(false)
  })
})
