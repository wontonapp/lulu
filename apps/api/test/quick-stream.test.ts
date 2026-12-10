import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { describe, expect, it } from 'vitest'

import { quickStream } from '../src/agent.js'
import type { ChatTarget } from '../src/magpie.js'

const config = { modelBaseUrl: 'http://127.0.0.1:9/v1', modelApiKey: 'k', modelName: 'm' } as unknown as Record<string, unknown>

function hangingFetch(signalSeen: { value?: AbortSignal }): typeof fetch {
  const encoder = new TextEncoder()
  return (async (_url: unknown, init?: { signal?: AbortSignal }) => {
    signalSeen.value = init?.signal
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"index":0,"delta":{"content":"[[answered]]\\n好"}}]}\n\n'))
      },
    }), { headers: { 'content-type': 'text/event-stream' } })
  }) as typeof fetch
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('the foreground stream', () => {
  it('keeps low reasoning regardless of the main default', async () => {
    let body = ''
    const encoder = new TextEncoder()
    const fetchImpl = (async (_url: unknown, init?: { body?: unknown }) => {
      body = String(init?.body ?? '')
      return new Response(new ReadableStream({ start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'))
        controller.close()
      } }), { headers: { 'content-type': 'text/event-stream' } })
    }) as typeof fetch
    const provider = createOpenAICompatible({ name: 'own', baseURL: 'http://127.0.0.1:9/v1', apiKey: 'k', fetch: fetchImpl })
    const model = { source: 'own', model: 'm', contextWindow: 8_000, maxOutput: 300, languageModel: provider.chatModel('m') } as ChatTarget
    await quickStream({ deps: { config: { ...config, modelReasoning: 'max' } } as never, model, system: '', messages: [{ role: 'user', content: '在吗' }], signal: new AbortController().signal, onText: () => {} })
    expect(JSON.parse(body)).toMatchObject({ reasoning_effort: 'low' })
  })

  it('throws when the call is aborted instead of returning an empty tail', async () => {
    const controller = new AbortController()
    const seen: { value?: AbortSignal } = {}
    const provider = createOpenAICompatible({ name: 'own', baseURL: 'http://127.0.0.1:9/v1', apiKey: 'k', fetch: hangingFetch(seen) })
    const model = { source: 'own', model: 'm', contextWindow: 8_000, maxOutput: 300, languageModel: provider.chatModel('m') } as ChatTarget
    let text = ''
    const call = quickStream({ deps: { config } as never, model, system: '', messages: [{ role: 'user', content: '在吗' }], signal: controller.signal, onText: (chunk) => { text += chunk } })
    await delay(80)
    controller.abort()
    await expect(call).rejects.toThrow()
    expect(text).toContain('好')
  })
})
