import { asSchema, jsonSchema, tool, type ToolSet } from 'ai'
import { describe, expect, it } from 'vitest'
import { findTool } from '@cellar/shared'

import { HELP_TOOLS } from '../src/connectors/builtin.js'
import { emailTools } from '../src/connectors/service.js'
import { buildConnectorTools, connectorNeedles } from '../src/connectors/agent-tools.js'
import { redactJson } from '../src/connectors/redact.js'
import { ConnectorError } from '../src/connectors/types.js'
import { HistoryError } from '../src/history/service.js'
import { parameterSchema } from '../src/agent.js'
import { buildHistoryTools } from '../src/history/tools.js'
import { MAX_OUTPUT_BYTES } from '../src/tool-output.js'
import { ToolError } from '../src/tools.js'
import { exposeConnectorTools } from '../src/connectors/expose.js'
import { ToolRegistry, definitionChars } from '../src/tools/registry.js'

type Executable = { execute: (args: Record<string, unknown>, options: { toolCallId: string }) => Promise<unknown> }

function registry(overrides: { config?: { toolTimeoutMs: number }; visitor?: boolean; guard?: (name: string) => string | null } = {}) {
  const events: { kind: string; payload: Record<string, unknown> }[] = []
  const calls: string[] = []
  const writes: { path: string; content: string }[] = []
  let settled = 0
  const built = new ToolRegistry({
    taskId: 't1',
    signal: new AbortController().signal,
    config: overrides.config ?? { toolTimeoutMs: 30_000 },
    visitor: overrides.visitor ?? false,
    write: async (path, content) => {
      writes.push({ path, content })
    },
    emit: async (kind, payload) => {
      events.push({ kind, payload: payload as Record<string, unknown> })
    },
    onCall: (name) => {
      calls.push(name)
    },
    onError: () => undefined,
    onSettled: () => {
      settled += 1
    },
    ...(overrides.guard ? { guard: overrides.guard } : {}),
  })
  return { built, events, calls, writes, settled: () => settled }
}

const schema = jsonSchema({ type: 'object', properties: { value: { type: 'string' } }, additionalProperties: true })

function fixed(result: unknown): ToolSet {
  return { sample: tool({ description: 'sample', inputSchema: schema, execute: async () => result }) } as unknown as ToolSet
}

describe('tool registry', () => {
  it('times out a history tool that never answers', async () => {
    const { built } = registry({ config: { toolTimeoutMs: 40 } })
    const tools = built.register('history', buildHistoryTools({ search: () => new Promise(() => undefined) } as never, { userId: 'u1', taskId: 't1', kind: 'main' }))
    const search = tools.search_history as unknown as Executable
    const error = await search.execute({ query: 'x' }, { toolCallId: 'c1' }).then(() => null, (caught: unknown) => caught)
    expect(error).toBeInstanceOf(ToolError)
    expect((error as ToolError).category).toBe('tool_timeout')
  })

  it('times out and folds connector output through the same path', async () => {
    const store = {
      forUser: () => [{ id: 'c1', name: '邮件', tools: [{ name: 'slow', description: '慢工具' }] }],
      secret: () => ({ values: {} }),
    }
    let answer: () => Promise<unknown> = () => new Promise(() => undefined)
    const service = { oauth: { getOwned: () => ({}) }, callTool: () => answer() }
    const { built, events, calls, writes } = registry({ config: { toolTimeoutMs: 40 } })
    const tools = built.register('connectors', buildConnectorTools(service as never, store as never, { taskId: 't1', userId: 'u1' }), {
      fold: true,
      eventArgs: (_name, args) => ({ ...args, value: '[REDACTED]' }),
    })
    const name = Object.keys(tools)[0]!
    const execute = (tools[name] as unknown as Executable).execute

    const timeout = await execute({}, { toolCallId: 'c1' }).then(() => null, (caught: unknown) => caught)
    expect((timeout as ToolError).category).toBe('tool_timeout')
    expect(calls).toEqual([name])

    answer = async () => ({ text: '字'.repeat(5_000) })
    const folded = await execute({}, { toolCallId: 'c2' })
    expect(String(folded)).toContain('[完整输出在 .work/context/')
    const call = events.find((event) => event.kind === 'tool.call' && event.payload.callId === 'c2')
    expect(call?.payload.args).toMatchObject({ value: '[REDACTED]' })
    expect(writes[0]?.content.length).toBeGreaterThan(5_000)
  })

  it('opens the breaker on the third failure in a row', async () => {
    const { built, events } = registry({ config: { toolTimeoutMs: 1_000 } })
    const tools = built.register('core', {
      flaky: tool({
        description: 'flaky',
        inputSchema: schema,
        execute: async (): Promise<string> => {
          throw new ToolError('tool_failed', '炸了')
        },
      }),
    } as unknown as ToolSet)
    const execute = (tools.flaky as unknown as Executable).execute
    const first = await execute({}, { toolCallId: 'c1' }).catch((error: Error) => error)
    const second = await execute({}, { toolCallId: 'c2' }).catch((error: Error) => error)
    const third = await execute({}, { toolCallId: 'c3' }).catch((error: Error) => error)
    expect((first as Error).message).toBe('炸了')
    expect((second as Error).message).toBe('炸了')
    expect((third as Error).message).toContain('连续 3 次失败')
    expect(events.filter((event) => event.kind === 'tool.result').at(-1)?.payload).toMatchObject({ ok: false, category: 'tool_failed' })
  })

  it('keeps visitor results inline and counts characters of the live table only', async () => {
    const { built } = registry({ visitor: true })
    const tools = built.register('core', fixed('长'.repeat(10_000)))
    const sample = tools.sample as unknown as Executable
    const answer = await sample.execute({}, { toolCallId: 'c1' })
    expect(String(answer)).toContain('[已截断，共 10000 字]')

    const chars = built.chars(new Set(['sample']))
    expect(chars).toBe(definitionChars('sample', fixed('x').sample!))
    expect(built.chars(new Set(['other']))).toBe(0)
  })

  it('gives email tools a schema and keeps one read_help', () => {
    for (const tool of emailTools()) expect(tool.inputSchema).toBeTruthy()
    expect(HELP_TOOLS.find((tool) => tool.name === 'read_help')?.agentHidden).toBe(true)
    expect(findTool('read_help')).toBeDefined()
  })
})

describe('behaviour the migration must not lose', () => {
  it('keeps connector and history error categories through the middleware', async () => {
    const { built, events } = registry()
    const store = { forUser: () => [{ id: 'c1', name: '邮件', tools: [{ name: 'fail', description: 'd' }] }], secret: () => ({ values: {} }) }
    const service = { oauth: { getOwned: () => ({}) }, callTool: async () => Promise.reject(new ConnectorError('upstream_error', 'fetch failed 502')) }
    const tools = built.register('connectors', buildConnectorTools(service as never, store as never, { taskId: 't1', userId: 'u1' }))
    const execute = (tools[Object.keys(tools)[0]!] as unknown as Executable).execute
    const connector = await execute({}, { toolCallId: 'c1' }).catch((error: unknown) => error)
    expect((connector as ConnectorError).category).toBe('upstream_error')
    expect(events.at(-1)?.payload.category).toBe('upstream_error')

    const history = built.register('history', buildHistoryTools({ readFile: async () => Promise.reject(new HistoryError('invalid_input', '版本号不对')) } as never, { userId: 'u1', taskId: 't1', kind: 'main' }))
    const read = (history.read_work_file as unknown as Executable).execute
    const invalid = await read({ work_id: 'w', file_id: 'f', version: 1 }, { toolCallId: 'c2' }).catch((error: unknown) => error)
    expect((invalid as ToolError).category).toBe('invalid_input')
    expect(events.at(-1)?.payload.category).toBe('invalid_input')
  })

  it('keeps an image field that is not a ToolImage', async () => {
    const { built, events } = registry()
    const tools = built.register('core', {
      listing: tool({ description: 'd', inputSchema: schema, execute: async () => ({ id: '1', image: 'https://cdn.example/a.png' }) }),
    } as unknown as ToolSet)
    const result = (await (tools.listing as unknown as Executable).execute({}, { toolCallId: 'c1' })) as { image?: string }
    expect(result.image).toBe('https://cdn.example/a.png')
    expect(events.at(-1)?.payload.result).toMatchObject({ image: 'https://cdn.example/a.png' })
  })

  it('is strict only where an unknown key would change the meaning', () => {
    const skip = parameterSchema(findTool('onboarding_skip')!)
    expect(skip.safeParse({ item: 'quiet' }).success).toBe(false)
    expect(skip.safeParse({ key: 'quiet' }).success).toBe(true)
    expect(skip.safeParse({}).success).toBe(true)
    expect(parameterSchema(findTool('preview_new')!).safeParse({ path: 'public/index.html' }).success).toBe(true)
    const recommend = parameterSchema(findTool('catalog_recommend')!)
    expect(recommend.safeParse({ question: 'q', items: [{ source: 's', ref: 'r', why: 'w', title: 'extra' }] }).success).toBe(true)
  })

  it('keeps required fields and enums enforced', () => {
    expect(parameterSchema(findTool('browser_open')!).safeParse({}).success).toBe(false)
    expect(parameterSchema(findTool('plan_update')!).safeParse({ stepId: 's', status: 'paused' }).success).toBe(false)
    expect(parameterSchema(findTool('plan_update')!).safeParse({ stepId: 's', status: 'done' }).success).toBe(true)
  })

  it('counts the wire schema, not Zod internals', () => {
    const definition = findTool('file_list')!
    const { built } = registry()
    built.register('core', { 'file_list': tool({ description: definition.description, inputSchema: parameterSchema(definition), execute: async () => undefined }) } as unknown as ToolSet)
    const wire = JSON.stringify(asSchema(parameterSchema(definition)).jsonSchema)
    expect(wire).toContain('"type":"object"')
    expect(built.chars(new Set(['file_list']))).toBe(definition.name.length + definition.description.length + wire.length)
    expect(built.chars()).toBe(built.chars(new Set(['file_list'])))
  })

  it('scrubs OAuth tokens as well as stored secrets in event args', async () => {
    const store = { forUser: () => [{ id: 'c1', name: 'x', tools: [{ name: 'y', description: 'd' }] }], secret: () => ({ values: {} }) }
    const service = { oauth: { getOwned: () => ({ tokens: { access_token: 'opaque-token-abc' } }) }, callTool: async () => ({ ok: true }) }
    expect(connectorNeedles(service as never, store as never, 'c1', 'u1')).toContain('opaque-token-abc')

    const { built, events } = registry()
    const tools = built.register('connectors', buildConnectorTools(service as never, store as never, { taskId: 't1', userId: 'u1' }), {
      eventArgs: (_name, args) => redactJson(args, connectorNeedles(service as never, store as never, 'c1', 'u1'), 2_000) as Record<string, unknown>,
    })
    const execute = (tools[Object.keys(tools)[0]!] as unknown as Executable).execute
    await execute({ note: 'opaque-token-abc' }, { toolCallId: 'c1' })
    expect(events[0]?.payload.args).toMatchObject({ note: '[REDACTED]' })
  })

  it('opens the breaker per registry and closes it after a success', async () => {
    const failing = registry()
    const other = registry()
    let fail = true
    const flaky = tool({ description: 'f', inputSchema: schema, execute: async (): Promise<string> => { if (fail) throw new ToolError('tool_failed', '炸'); return 'ok' } })
    const one = failing.built.register('core', { flaky } as unknown as ToolSet)
    const two = other.built.register('core', { flaky } as unknown as ToolSet)
    const run1 = (one.flaky as unknown as Executable).execute
    const run2 = (two.flaky as unknown as Executable).execute
    await run1({}, { toolCallId: 'a' }).catch(() => undefined)
    await run1({}, { toolCallId: 'b' }).catch(() => undefined)
    await run2({}, { toolCallId: 'c' }).catch(() => undefined)
    expect(((await run1({}, { toolCallId: 'd' }).catch((error: unknown) => error)) as Error).message).toContain('连续 3 次失败')
    // A success resets the streak inside its registry; the other one keeps its own count.
    fail = false
    expect(await run2({}, { toolCallId: 'e' })).toBe('ok')
    expect(await run1({}, { toolCallId: 'f' })).toBe('ok')
    fail = true
    await run1({}, { toolCallId: 'g' }).catch(() => undefined)
    await run1({}, { toolCallId: 'h' }).catch(() => undefined)
    expect(((await run1({}, { toolCallId: 'i' }).catch((error: unknown) => error)) as Error).message).toContain('连续 3 次失败')
  })

  it('keeps agentHidden connector tools out of the agent table', () => {
    const store = { forUser: () => [{ id: 'c1', name: 'zings-help', tools: [{ name: 'shown', description: 'd' }, { name: 'read_help', description: 'd', agentHidden: true }] }] }
    expect(exposeConnectorTools(store as never, 'u1').map((tool) => tool.remoteTool)).toEqual(['shown'])
  })
})

describe('round 2 regressions', () => {
  it('still emits a paired result when the guard stops the call', async () => {
    const { built, events, settled } = registry({ guard: (name) => (name === 'browser_open' ? '自检够了' : null) })
    const tools = built.register('core', { 'browser_open': tool({ description: 'd', inputSchema: schema, execute: async () => 'ran' }) } as unknown as ToolSet)
    const result = await (tools['browser_open'] as unknown as Executable).execute({}, { toolCallId: 'c1' })
    expect(result).toMatchObject({ stopped: true })
    expect(events.map((event) => event.kind)).toEqual(['tool.call', 'tool.result'])
    expect(events[1]?.payload).toMatchObject({ ok: true, result: { stopped: true } })
    expect(settled()).toBe(1)
  })

  it('scrubs a token refreshed during the call when the call then fails', async () => {
    let token = 'old-opaque-token'
    const store = { forUser: () => [{ id: 'c1', name: 'x', tools: [{ name: 'y', description: 'd' }] }], secret: () => ({ values: {} }) }
    const service = {
      oauth: { getOwned: () => ({ tokens: { access_token: token } }) },
      callTool: async (): Promise<unknown> => {
        token = 'new-opaque-token'
        throw new Error(`refresh failed with ${token} after old-opaque-token`)
      },
    }
    const { built, events } = registry()
    const tools = built.register('connectors', buildConnectorTools(service as never, store as never, { taskId: 't1', userId: 'u1' }))
    const execute = (tools[Object.keys(tools)[0]!] as unknown as Executable).execute
    const error = (await execute({}, { toolCallId: 'c1' }).catch((caught: unknown) => caught)) as Error
    expect(error.message).not.toContain('new-opaque-token')
    expect(error.message).not.toContain('old-opaque-token')
    expect(error.message).toContain('[REDACTED]')
    expect(events.at(-1)?.payload.error).toBe(error.message)
  })
})

describe('exempt tools still obey the output ceiling', () => {
  it('caps a huge file_read result instead of skipping the fold path', async () => {
    const { built, writes } = registry()
    const huge = '行\n'.repeat(1_400_000)
    const tools = built.register('core', { file_read: tool({ description: 'd', inputSchema: schema, execute: async () => ({ path: 'big.txt', text: huge }) }) } as unknown as ToolSet)
    const result = (await (tools.file_read as unknown as Executable).execute({}, { toolCallId: 'c1' })) as { text: string }
    expect(writes).toHaveLength(0)
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(MAX_OUTPUT_BYTES)
    expect(result.text).toContain('后半段没有保存')
  })

  it('caps a JSON result whose short fields hide a big array', async () => {
    const { built } = registry()
    const rows = Array.from({ length: 120_000 }, (_, index) => ({ index, text: 'x'.repeat(40) }))
    const tools = built.register('core', { 'connector_x': tool({ description: 'd', inputSchema: schema, execute: async () => ({ message: 'ok', rows }) }) } as unknown as ToolSet, { fold: false })
    const result = await (tools['connector_x'] as unknown as Executable).execute({}, { toolCallId: 'c1' })
    expect(Buffer.byteLength(String(result))).toBeLessThanOrEqual(MAX_OUTPUT_BYTES)
    expect(String(result)).toContain('后半段没有保存')
  })
})

const VISITOR_MAX = 8_000

function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return String(value)
  }
}

const cyclic: Record<string, unknown> = { ok: true }
cyclic.self = cyclic

class PrototypeThrows {
  text = 'hello'
  toJSON(): unknown {
    throw new Error('proto boom')
  }
}

class PrototypeVoids {
  text = 'hello'
  toJSON(): unknown {
    return undefined
  }
}

const ceilingCases: [string, (() => unknown), { file?: string; content?: string; explains?: true; verbatim?: 'string' | 'object'; decoded?: number }][] = [
  ['circular field', () => ({ text: 'hello', self: cyclic }), { explains: true }],
  ['bigint field', () => ({ text: 'hello', big: 2n }), { explains: true }],
  ['top-level bigint', () => 2n, { explains: true }],
  ['self wrapper', () => { const wrapper: { type: string; value?: unknown } = { type: 'text' }; wrapper.value = wrapper; return wrapper }, { explains: true }],
  ['top-level function', () => (() => 'x'), { explains: true }],
  ['top-level symbol', () => Symbol('x'), { explains: true }],
  ['toJSON returning undefined', () => ({ toJSON: () => undefined }), { explains: true }],
  ['text part', () => ({ type: 'text', value: `line 0\nline 1\n${'body\n'.repeat(2_000)}` }), { file: 'line 0\nline 1\n' }],
  ['json part', () => ({ type: 'json', value: { stdout: 'a\nb\n'.repeat(1_500) } }), { file: 'a\nb\n' }],
  ['stdout and stderr', () => ({ exitCode: 1, stdout: 'out line\n'.repeat(2_000), stderr: 'FATAL_STDERR_MARK' }), { file: 'out line\n' }],
  ['escaped newlines', () => ({ path: 'data.txt', text: 'a\n'.repeat(800_000) }), {}],
  ['escaped quotes', () => ({ path: 'data.txt', text: '"a"'.repeat(550_000) }), {}],
  ['control bytes', () => ({ path: 'data.txt', text: '\u0001'.repeat(500_000) }), {}],
  ['newlines then Chinese', () => ({ path: 'data.txt', text: `ab${'\n'.repeat(75)}${'中'.repeat(700_000)}` }), {}],
  ['visitor Chinese string', () => '中'.repeat(3_000), { verbatim: 'string' }],
  ['visitor Chinese object', () => ({ title: '测试', content: '中'.repeat(3_000) }), { verbatim: 'object' }],
  ['300 KB bytes', () => new Uint8Array(300_000).fill(0x41), { decoded: 300_000 }],
  ['5 KB bytes', () => new Uint8Array(5_000).fill(0x41), { decoded: 5_000 }],
  ['big sibling array', () => ({ message: 'ok', rows: Array.from({ length: 120_000 }, (_, index) => ({ index, text: 'x'.repeat(40) })) }), { content: '"rows":[{"index":0' }],
  ['business value field', () => ({ value: 'ok', rows: Array.from({ length: 120_000 }, (_, index) => ({ index, text: 'x'.repeat(40) })) }), { content: '"rows":[{"index":0' }],
  ['business value with bigint', () => ({ value: 'ok', big: 2n }), { explains: true }],
  ['business value with cycle', () => ({ value: 'ok', self: cyclic }), { explains: true }],
  ['wrapper with big extra', () => ({ type: 'text', value: 'hi', extra: 'x'.repeat(3_000_000) }), {}],
  ['wrapper around big text object', () => ({ type: 'json', value: { path: 'x', text: 'a'.repeat(3_000_000) } }), { content: 'aaaaaaaa' }],
  ['nested wrapper around big text object', () => ({ type: 'json', value: { type: 'json', value: { path: 'x', text: 'a'.repeat(3_000_000) } } }), { content: 'aaaaaaaa' }],
  ['wrapper around escaped text', () => ({ type: 'text', value: 'a\n'.repeat(800_000) }), {}],
  ['wrapper around 300 KB bytes', () => ({ type: 'text', value: new Uint8Array(300_000).fill(0x41) }), {}],
  ['wrapper around 5 KB bytes', () => ({ type: 'text', value: new Uint8Array(5_000).fill(0x41) }), {}],
  ['prototype toJSON throws', () => new PrototypeThrows(), { explains: true }],
  ['prototype toJSON voids', () => new PrototypeVoids(), { explains: true }],
]

const ceilingCells = ceilingCases.flatMap(([name, make, want]) => [
  { entry: 'foldable', name, make, want },
  { entry: 'fold:false', name, make, want },
  { entry: 'visitor', name, make, want },
])

describe.each(ceilingCells)('$entry / $name', ({ entry, name, make, want }) => {
  it('never exceeds the ceiling', async () => {
    const visitor = entry === 'visitor'
    const { built, writes } = registry({ visitor })
    const tools = built.register('core', fixed(make()), entry === 'fold:false' ? { fold: false } : {})
    const result = await (tools.sample as unknown as Executable).execute({}, { toolCallId: 'c1' })
    const text = textOf(result)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(MAX_OUTPUT_BYTES)
    if (visitor) expect(text.length).toBeLessThanOrEqual(VISITOR_MAX + 40)
    if (visitor && want.verbatim === 'string') expect(result).toBe(make())
    if (visitor && want.verbatim === 'object') {
      expect(result).toEqual(make())
      expect(text).not.toContain('已截断')
    }
    if (want.decoded === 5_000 && visitor) expect(result).toBe('A'.repeat(5_000))
    if (want.decoded !== undefined && want.decoded > VISITOR_MAX && visitor) expect(String(result).startsWith('A'.repeat(VISITOR_MAX))).toBe(true)
    if (want.decoded !== undefined && entry === 'fold:false') expect(result).toBe('A'.repeat(want.decoded))
    if (entry === 'foldable' && want.file !== undefined) expect(writes).toHaveLength(1)
    if (writes[0] !== undefined) {
      expect(Buffer.byteLength(writes[0].content)).toBeLessThanOrEqual(MAX_OUTPUT_BYTES)
      if (want.file !== undefined) {
        expect(writes[0].content).toContain(want.file)
        expect(writes[0].content).not.toContain('\\n')
      }
      if (name === 'stdout and stderr') expect(writes[0].content).toContain('FATAL_STDERR_MARK')
      if (want.content !== undefined) expect(writes[0].content).toContain(want.content)
    } else if (want.explains === true) {
      expect(text).toContain('无法转成文本')
    }
  })
})
