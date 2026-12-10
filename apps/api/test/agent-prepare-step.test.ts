import { expect, it, vi } from 'vitest'

import type { ToolSet } from 'ai'

let captured: { prepareStep?: (input: { messages: unknown[] }) => Promise<{ tools?: ToolSet } | undefined> } = {}

vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>()
  return {
    ...actual,
    createOpenAICompatible: () => ({ chatModel: () => ({}) }),
    streamText: (options: typeof captured) => {
      captured = options
      return { fullStream: (async function* () {})() }
    },
  }
})

const { runTurn } = await import('../src/agent.js')

it('hands expanded tools to the next step of the real prepareStep', async () => {
  const base = { description: 'base', inputSchema: {} }
  const extra = { description: 'extra', inputSchema: {} }
  const expanded = { base, extra }
  const hooks = {
    assistantStart: async () => 'm',
    assistantToken: async () => undefined,
    assistantEnd: async () => undefined,
    reasoningToken: async () => undefined,
    reasoningEnd: async () => undefined,
    takePending: async () => [],
    isWaiting: () => false,
    isFinished: () => false,
    setWaiting: () => undefined,
    setFinished: () => undefined,
    signal: new AbortController().signal,
  }
  await runTurn({
    deps: { config: { modelBaseUrl: 'http://x', modelApiKey: 'k', modelName: 'm', modelTimeoutMs: 5_000, modelMaxSteps: 2, modelMaxOutputTokens: 100, modelReasoning: false } } as never,
    taskId: 't', history: [], prompt: 'hi', tools: { base } as never, hooks: hooks as never,
    toolsForStep: () => expanded as never,
  })
  const step = await captured.prepareStep!({ messages: [] })
  expect(step?.tools).toEqual(expanded)
})
