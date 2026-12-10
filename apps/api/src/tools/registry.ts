import { asSchema, type ToolSet } from 'ai'

import { toolText, type EventKind, type EventPayloads } from '@cellar/shared'

import { classifyError } from '../agent.js'
import { capResult, foldOrInline, inlineVisitor, shouldFold } from '../tool-output.js'

import { ToolError } from '../tools.js'
import type { ToolImage } from '../tool-images.js'

/**
 * Every tool source goes through one execution path. The wrapper below is the
 * only place that times a call, times it out, folds a big result, reports it,
 * and opens the breaker after three failures in a row; providers only supply
 * tools and the policy for them.
 */
export type ToolProvider =
  | 'core'
  | 'history'
  | 'connectors'
  | 'cobuild'
  | 'onboarding'
  | 'skills'
  | 'catalog'

export interface ToolPolicy {
  /** A cap of the caller's own: the configured timeout still applies on top. */
  timeoutMs?: number
  /** Core tools advance the turn's step counter used by the read memo. */
  step?: boolean
  /** Tool results are large by nature; fold instead of inlining. Default true. */
  fold?: boolean
  /** Extra event fields for display (connector id, mutating). */
  eventPayload?(name: string): Record<string, unknown>
  /** Arguments as they may appear in events (connector args carry secrets). */
  eventArgs?(name: string, args: Record<string, unknown>): Record<string, unknown>
}

export interface RegistryHooks {
  taskId: string
  signal: AbortSignal
  config: { toolTimeoutMs: number }
  visitor: boolean
  /** Host path writer for folded results. */
  write(relative: string, content: string): Promise<unknown>
  emit<K extends EventKind>(kind: K, payload: EventPayloads[K]): Promise<unknown>
  onCall(name: string, args: Record<string, unknown>): void
  onStep?(): void
  onError(): void
  onSettled(): void
  displayHook?(name: string, args: Record<string, unknown>): void
  onImage?(image: ToolImage): void
  guard?(name: string): string | null
}

/** The configured timeout; a tool may ask for longer, never shorter than 1 s. */
function limitOf(asked: unknown, configured: number, own?: number): number {
  const request = typeof asked === 'number' && Number.isFinite(asked) ? Math.min(Math.max(asked, 1_000), 300_000) : 0
  return Math.max(configured, own ?? 0, request)
}

/** Characters a tool adds to a prompt: its name, description and schema. */
export function definitionChars(name: string, tool: { description?: string | ((options: never) => string); inputSchema?: Parameters<typeof asSchema>[0] }): number {
  const description = typeof tool.description === 'string' ? tool.description.length : 0
  const schema = tool.inputSchema === undefined ? '[]' : JSON.stringify(asSchema(tool.inputSchema).jsonSchema)
  return name.length + description + schema.length
}

/** `tool.result` only declares the connector id; mutating is a call-time field. */
function resultExtra(extra: Record<string, unknown> | undefined): Record<string, unknown> {
  return extra !== undefined && 'connectorId' in extra ? { connectorId: extra.connectorId } : {}
}

function isToolImage(value: unknown): value is ToolImage {
  return typeof value === 'object' && value !== null && 'label' in value && 'mime' in value && 'data' in value
}

export class ToolRegistry {
  readonly #hooks: RegistryHooks
  readonly #failures = new Map<string, number>()
  readonly #providers = new Map<ToolProvider, { tools: ToolSet; policy: ToolPolicy }>()

  constructor(hooks: RegistryHooks) {
    this.#hooks = hooks
  }

  /** Adds or replaces a provider's table; returns the wrapped tools added. */
  register(id: ToolProvider, tools: ToolSet, policy: ToolPolicy = {}): ToolSet {
    this.#providers.set(id, { tools, policy })
    return this.wrapAll(id)
  }

  /** A provider's live table changed; the built tool set must take the new one. */
  replace(id: ToolProvider, tools: ToolSet, policy?: ToolPolicy): ToolSet {
    return this.register(id, tools, { ...this.#providers.get(id)?.policy, ...policy })
  }

  /** All tools, wrapped and in provider order. */
  build(): ToolSet {
    const out: ToolSet = {}
    for (const [id, provider] of this.#providers) Object.assign(out, this.wrapAll(id, provider.tools, provider.policy))
    return out
  }

  /** Prompt characters of the given names (default: every provider), for budgeting. */
  chars(only?: ReadonlySet<string>): number {
    let total = 0
    for (const provider of this.#providers.values()) {
      for (const [name, tool] of Object.entries(provider.tools)) {
        if (only === undefined || only.has(name)) total += definitionChars(name, tool)
      }
    }
    return total
  }

  /** A table wrapped with a provider's policy without replacing what it has. */
  wrapProvider(id: ToolProvider, tools: ToolSet): ToolSet {
    return this.wrapAll(id, tools, this.#providers.get(id)?.policy ?? {})
  }

  private wrapAll(id: ToolProvider, tools: ToolSet = this.#providers.get(id)?.tools ?? {}, policy: ToolPolicy = this.#providers.get(id)?.policy ?? {}): ToolSet {
    const out: ToolSet = {}
    for (const [name, tool] of Object.entries(tools)) out[name] = this.wrap(name, tool, policy)
    return out
  }

  /**
   * The one execution path: call hook → event → guard → timeout → run → image,
   * fold/cut → display hook → result event; on failure the error event, the
   * breaker and the thrown error. Timing hooks bracket every path.
   */
  private wrap(name: string, tool: ToolSet[string], policy: ToolPolicy): ToolSet[string] {
    const hooks = this.#hooks
    const run = tool.execute
    if (run === undefined) return tool
    return {
      ...tool,
      execute: async (args: Record<string, unknown>, options: { toolCallId: string }) => {
        const callId = options.toolCallId
        const extra = policy.eventPayload?.(name)
        hooks.onCall(name, args)
        if (policy.step) hooks.onStep?.()
        const limit = limitOf(args.timeoutMs, hooks.config.toolTimeoutMs, policy.timeoutMs)
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), limit)
        const timeout = new Promise<never>((_, reject) => {
          controller.signal.addEventListener('abort', () =>
            reject(new ToolError('tool_timeout', `${toolText(name).running.slice(0, 12)}超时（${Math.round(limit / 1000)} 秒），已经停下`)), { once: true })
        })
        try {
          await hooks.emit('tool.call', { taskId: hooks.taskId, callId, name, args: policy.eventArgs?.(name, args) ?? args, ...extra })
          const stopped = hooks.guard?.(name)
          if (stopped) {
            const result = { text: stopped, stopped: true }
            await hooks.emit('tool.result', { taskId: hooks.taskId, callId, ok: true, result, ...resultExtra(extra) })
            return result
          }
          const work = run(args, { ...options, abortSignal: AbortSignal.any([hooks.signal, controller.signal]) } as never)
          let result = await Promise.race([work, timeout])
          if (result && typeof result === 'object' && 'image' in result && isToolImage(result.image)) {
            hooks.onImage?.(result.image)
            const rest: Record<string, unknown> = { ...result }
            delete rest.image
            result = rest
          }
          if (policy.fold !== false && shouldFold(name, result, hooks.visitor)) {
            result = await foldOrInline(result, (relative, content) => hooks.write(relative, content), callId, name)
          } else if (hooks.visitor) {
            result = capResult(inlineVisitor(result))
          } else {
            result = capResult(result)
          }
          hooks.displayHook?.(name, args)
          await hooks.emit('tool.result', { taskId: hooks.taskId, callId, ok: true, result: clip(result), ...resultExtra(extra) })
          this.#failures.delete(name)
          return result
        } catch (error) {
          hooks.onError()
          const message = error instanceof Error ? error.message.slice(0, 2_000) : String(error)
          await hooks.emit('tool.result', {
            taskId: hooks.taskId,
            callId,
            ok: false,
            error: message,
            category: classifyError(error),
            ...resultExtra(extra),
          })
          const streak = (this.#failures.get(name) ?? 0) + 1
          this.#failures.set(name, streak)
          if (streak >= 3) {
            const hint = name.startsWith('browser_')
              ? '预览打不开先用 preview_update 重新发布，确认返回地址能开；本地文件用 /task/public/… 自检'
              : name === 'shell_run'
                ? '把命令拆小，先 ls、curl 看现象，或改用文件工具'
                : '先检查输入，或者换一种做法'
            throw new ToolError('tool_failed', `${name} 连续 ${streak} 次失败，先停下。最后一次：${message}。${hint}`)
          }
          throw error
        } finally {
          clearTimeout(timer)
          hooks.onSettled()
        }
      },
    }
  }
}

/** Event payloads keep long results readable. */
function clip(value: unknown, limit = 4_096): unknown {
  if (value === undefined) return undefined
  const text = JSON.stringify(value)
  return text.length <= limit ? value : { truncated: text.slice(0, limit) }
}
