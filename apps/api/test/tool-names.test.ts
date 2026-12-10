import { createServer } from 'node:http'

import { TOOLS } from '@cellar/shared'
import { jsonSchema, tool, type ToolSet } from 'ai'
import { describe, expect, it } from 'vitest'

import { runTurn } from '../src/agent.js'
import { agentToolName } from '../src/connectors/expose.js'
import type { ApiConfig } from '../src/config.js'

const LEGAL = /^[A-Za-z0-9_-]{1,64}$/

describe('tool names on the wire', () => {
  it('keeps the whole catalogue legal and unique', () => {
    const names = TOOLS.map((entry) => entry.name)
    expect(names.every((name) => LEGAL.test(name))).toBe(true)
    expect(new Set(names).size).toBe(names.length)
  })

  it('derives legal connector names under the limit', () => {
    const one = agentToolName('connector-id-1', 'mail.send')
    const two = agentToolName('connector-id-1', 'a/b:c.d')
    for (const name of [one, two]) {
      expect(name).toMatch(LEGAL)
      expect(name.length).toBeLessThanOrEqual(64)
    }
    expect(one).not.toBe(two)
    expect(agentToolName('connector-id-1', 'mail.send')).toBe(one)
    expect(agentToolName('c', 'a.b')).not.toBe(agentToolName('c', 'a_b'))
    const long = agentToolName('c', 'a'.repeat(200))
    expect(long).toMatch(LEGAL)
    expect(long.length).toBeLessThanOrEqual(64)
  })

  it('sends legal names only and runs the tool the model called', async () => {
    const sent: string[][] = []
    let at = 0
    const server = createServer((request, response) => {
      let raw = ''
      request.on('data', (chunk) => { raw += chunk })
      request.on('end', () => {
        const body = JSON.parse(raw) as { tools: { function: { name: string } }[] }
        sent.push(body.tools.map((entry) => entry.function.name))
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        const chunk = (delta: unknown, finish: string | null = null): string =>
          `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
        if (at < 2) {
          at += 1
          response.write(chunk({ tool_calls: [{ index: 0, id: `c${at}`, type: 'function', function: { name: 'channel_send', arguments: '{"text":"hi"}' } }] }))
          response.write(chunk({}, 'tool_calls'))
        } else {
          response.write(chunk({ content: '好' }))
          response.write(chunk({}, 'stop'))
        }
        response.end('data: [DONE]\n\n')
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`
    try {
      const ran: unknown[] = []
      const tools = { channel_send: tool({ description: 'd', inputSchema: jsonSchema({ type: 'object' }), execute: async (args: unknown) => { ran.push(args); return { status: 'sent' } } }) } as unknown as ToolSet
      const config = { modelBaseUrl: base, modelApiKey: 'x', modelName: 'm', modelTimeoutMs: 10_000, modelMaxSteps: 4, modelReasoning: false, modelMaxOutputTokens: 100 } as unknown as ApiConfig
      await runTurn({
        deps: { config } as never,
        taskId: 't',
        history: [],
        prompt: '发一下',
        tools,
        hooks: {
          assistantStart: async () => 'm1', assistantToken: async () => undefined, assistantEnd: async () => undefined,
          reasoningToken: async () => undefined, reasoningEnd: async () => undefined, takePending: async () => [],
          isWaiting: () => false, setWaiting: () => undefined, isFinished: () => false, setFinished: () => undefined,
          signal: AbortSignal.timeout(10_000),
        },
      })
      expect(sent).toHaveLength(3)
      expect(sent.every((names) => names.every((name) => LEGAL.test(name)))).toBe(true)
      expect(ran).toEqual([{ text: 'hi' }, { text: 'hi' }])
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
