import { toolText, TOOLS, type ErrorCategory, type EventKind, type EventPayloads, type ToolDefinition, type ToolParameter } from '@cellar/shared'
import { streamText, tool, type ModelMessage, type ToolSet, type UserContent } from 'ai'
import { z } from 'zod'

import type { ApiConfig } from './config.js'
import { ExecUnavailable } from './exec.js'
import { executeTool, ToolError, VISITOR_TOOLS, type ToolContext } from './tools.js'
import { modelFor, type ChatTarget } from './magpie.js'
import { classifyModelError, ModelError } from './models/types.js'
import { disableMarks, explicitMarks, stripMarks, SYSTEM } from './prompt.js'
import { foldOrInline, inlineVisitor, shouldFold } from './tool-output.js'
import { imageMessage, pruneImages, type ToolImage } from './tool-images.js'
import { stepNotice } from './self-check.js'

export interface AgentDeps {
  config: ApiConfig
}

export interface TurnHooks {
  assistantStart(): Promise<string>
  assistantToken(text: string): Promise<void>
  assistantEnd(): Promise<void>
  reasoningToken(text: string): Promise<void>
  reasoningEnd(durationMs: number): Promise<void>
  takePending(): Promise<ModelMessage[]>
  /** True once ask_user ran in this turn: the step finishes, then the turn ends. */
  isWaiting(): boolean
  /** Marks the turn as waiting; tests use it in place of a real ask_user call. */
  setWaiting(): void
  /** True once task_finish ran: the current step ends the turn. */
  isFinished(): boolean
  /** Marks the turn finished; tests use it in place of a real task_finish call. */
  setFinished(summary: string): void
  signal: AbortSignal
}

export interface TurnResult {
  status: 'done' | 'waiting_user'
  hitLimit: boolean
  usage: { inputTokens: number; outputTokens: number; cachedInputTokens?: number }
  /** False when the gateway never reported usage and the caller must estimate. */
  usageReported: boolean
}

export interface TurnBudget {
  /** Fold old tool results / drop old turns; may throw ContextOverflow. */
  shrink(messages: ModelMessage[], pending: ModelMessage[], signal: AbortSignal): Promise<{ messages: ModelMessage[]; folded: boolean }>
}

export { SYSTEM }


const schemaCache = new WeakMap<ToolDefinition, z.ZodType<Record<string, unknown>>>()

function fieldSchema(parameter: ToolParameter): z.ZodTypeAny {
  let field: z.ZodTypeAny =
    parameter.type === 'number'
      ? z.number()
      : parameter.type === 'boolean'
        ? z.boolean()
        : parameter.type === 'array'
          ? parameter.items
            ? z.array(z.object(shapeOf(parameter.items)))
            : z.array(z.string())
          : parameter.type === 'object'
            ? z.record(z.string(), z.unknown())
            : z.string()
  if (parameter.enum) field = z.enum(parameter.enum as [string, ...string[]])
  if (parameter.description !== '') field = field.describe(parameter.description)
  return field
}

function shapeOf(parameters: readonly ToolParameter[]): Record<string, z.ZodTypeAny> {
  const shape: Record<string, z.ZodTypeAny> = {}
  for (const parameter of parameters) {
    const field = fieldSchema(parameter)
    shape[parameter.name] = parameter.required ? field : field.optional()
  }
  return shape
}

export function parameterSchema(definition: ToolDefinition): z.ZodType<Record<string, unknown>> {
  const cached = schemaCache.get(definition)
  if (cached) return cached
  const schema = z.object(shapeOf(definition.parameters)) as z.ZodType<Record<string, unknown>>
  schemaCache.set(definition, schema)
  return schema
}

export function classifyError(error: unknown): ErrorCategory {
  if (error instanceof ToolError) return error.category
  if (error instanceof ModelError) return error.category
  const status = (error as { status?: number; statusCode?: number } | undefined)?.status ?? (error as { statusCode?: number } | undefined)?.statusCode
  if (status && status >= 400) return classifyModelError(status, error instanceof Error ? error.message : '')
  if (error instanceof ExecUnavailable) return 'sandbox_unavailable'
  const message = error instanceof Error ? error.message : String(error)
  if (/context_length|context window|maximum context|too long/i.test(message)) return 'context_overflow'
  if (/timed out|timeout/i.test(message)) return 'tool_timeout'
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|socket|429|502|503/i.test(message)) {
    return /searxng|page|http/i.test(message) ? 'upstream_unavailable' : 'model_unavailable'
  }
  return 'tool_failed'
}

function clip(value: unknown, limit = 4_096): unknown {
  if (value === undefined) return undefined
  const text = JSON.stringify(value)
  return text.length <= limit ? value : { truncated: text.slice(0, limit) }
}

export function buildTools(
  context: ToolContext,
  emit: <K extends EventKind>(kind: K, payload: EventPayloads[K]) => Promise<unknown>,
  signal: AbortSignal,
): ToolSet {
  const tools: ToolSet = {}
  const failures = new Map<string, number>()
  for (const definition of TOOLS) {
    if (context.visitor && VISITOR_TOOLS[definition.name] !== true) continue
    tools[definition.name] = tool({
      description: definition.description,
      inputSchema: parameterSchema(definition),
      execute: async (args: Record<string, unknown>, options: { toolCallId: string }) => {
        const callId = options.toolCallId
        // The turn marks the tool before anyone watching the stream can react.
        context.onToolCall?.(definition.name, args)
        await emit('tool.call', { taskId: context.taskId, callId, name: definition.name, args })
        context.stepNumber = (context.stepNumber ?? 0) + 1
        const stopped = context.guard?.(definition.name)
        if (stopped) {
          const result = { text: stopped, stopped: true }
          await emit('tool.result', { taskId: context.taskId, callId, ok: true, result })
          context.onToolSettled?.()
          return result
        }
        // shell_run/python_run may ask for up to 300 s; the outer cut must not be shorter.
        const asked = typeof args.timeoutMs === 'number' && Number.isFinite(args.timeoutMs) ? Math.min(Math.max(args.timeoutMs, 1_000), 300_000) : 0
        const limit = Math.max(context.config.toolTimeoutMs, asked)
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), limit)
        try {
          const work = executeTool(definition.name, { ...args, __callId: callId }, {
            ...context,
            signal: AbortSignal.any([signal, controller.signal]),
          })
          const timeout = new Promise<never>((_, reject) => {
            controller.signal.addEventListener('abort', () =>
              reject(new ToolError('tool_timeout', `${toolText(definition.name).running.slice(0, 12)}超时（${Math.round(limit / 1000)} 秒），已经停下`)), { once: true })
          })
          let result = await Promise.race([work, timeout])
          const image = result && typeof result === 'object' ? (result as { image?: ToolImage }).image : undefined
          if (image) {
            context.onImage?.(image)
            const { image: _image, ...rest } = result as Record<string, unknown> & { image: unknown }
            result = rest
          }
          if (shouldFold(definition.name, result, context.visitor === true)) {
            result = await foldOrInline(result, (relative, content) => context.paths.write(context.userId, context.taskId, relative, content), callId, definition.name)
          } else if (context.visitor === true) {
            result = inlineVisitor(result)
          }
          context.displayHook?.(definition.name, args)
          await emit('tool.result', { taskId: context.taskId, callId, ok: true, result: clip(result) })
          failures.delete(definition.name)
          return result
        } catch (error) {
          context.onToolError?.()
          const message = error instanceof Error ? error.message.slice(0, 2_000) : String(error)
          await emit('tool.result', {
            taskId: context.taskId,
            callId,
            ok: false,
            error: message,
            category: classifyError(error),
          })
          const streak = (failures.get(definition.name) ?? 0) + 1
          failures.set(definition.name, streak)
          if (streak >= 3) {
            const hint = definition.name.startsWith('browser_')
              ? '预览打不开先用 preview_update 重新发布，确认返回地址能开；本地文件用 /task/public/… 自检'
              : definition.name === 'shell_run'
                ? '把命令拆小，先 ls、curl 看现象，或改用文件工具'
                : '先检查输入，或者换一种做法'
            throw new ToolError('tool_failed', `${definition.name} 连续 ${streak} 次失败，先停下。最后一次：${message}。${hint}`)
          }
          throw error
        } finally {
          clearTimeout(timer)
          context.onToolSettled?.()
        }
      },
    })
  }
  return tools
}

function pendingOrUndefined(
  messages: ModelMessage[],
  original: ModelMessage[],
  stepTools: ToolSet | undefined,
  extra: { tools?: ToolSet },
): { tools?: ToolSet; messages?: ModelMessage[] } | undefined {
  if (messages === original && !stepTools) return undefined
  return { ...extra, ...(messages === original ? {} : { messages }) }
}

export async function runTurn(
  input: {
    deps: AgentDeps
    taskId: string
    history: ModelMessage[]
    prompt: UserContent
    tools: ToolSet
    /** Replaces the tool list for later steps, after the model loaded more. */
    toolsForStep?: () => ToolSet | undefined
    hooks: TurnHooks
    /** Background and summary pairs, ahead of the conversation. */
    prelude?: ModelMessage[]
    /** Absent only in tests: the platform model. */
    model?: ChatTarget
    budget?: TurnBudget
    /** Images tools asked the model to see; drained on the next step. */
    images?: ToolImage[]
    /** Context really folded or truncated; per-turn read cache is stale. */
    onShrink?: () => void
    /** Receives usage as it is reported, already split by phase. */
    onUsage?: (phase: 'first' | 'follow', usage: { inputTokens: number; outputTokens: number; cachedInputTokens: number; cacheWriteTokens: number }) => void
    retried?: boolean
    /** One retry after the upstream refused cache marks. */
    withoutMarks?: boolean
  },
): Promise<TurnResult> {
  const { deps, hooks } = input
  const target = input.model ?? modelFor({ config: deps.config }, undefined, 'agent')
  const budget = input.budget

  const prompt = input.prompt
  const messages: ModelMessage[] = [...(input.prelude ?? []), ...input.history, { role: 'user', content: prompt }]
  let usage = { input: 0, output: 0, cachedInput: 0, cacheWrite: 0 }
  let usageReported = false
  let hitLimit = false
  let wroteText = false
  let stepIndex = 0
  let warnedSteps = false
  let wroteShard = false
  let follow: { inputTokens: number; outputTokens: number; cachedInputTokens: number; cacheWriteTokens: number } | null = null
  const flushFollow = (): void => {
    if (follow && follow.inputTokens + follow.outputTokens + follow.cachedInputTokens > 0) input.onUsage?.('follow', follow)
    follow = null
  }

  // The SDK's first-chunk timer only starts after response headers; a model that
  // never answers at all needs its own deadline from request start. Between
  // steps that deadline has to be re-armed: a wedged later request otherwise
  // waits for TASK_MAX_MS.
  const idle = new AbortController()
  const idleMs = deps.config.modelTimeoutMs
  let headerTimer: NodeJS.Timeout | undefined
  const clearHeaderTimer = (): void => {
    clearTimeout(headerTimer)
    headerTimer = undefined
  }
  const armHeaderTimer = (): void => {
    clearHeaderTimer()
    headerTimer = setTimeout(
      () => idle.abort(new DOMException(`Model idle timeout of ${idleMs}ms exceeded`, 'TimeoutError')),
      idleMs,
    )
  }
  armHeaderTimer()
  const result = streamText({
    model: target.languageModel,
    system: SYSTEM,
    messages,
    reasoning: deps.config.modelReasoning,
    tools: input.tools,
    stopWhen: (context) => {
      // task_finish and ask_user both end the turn after the current step: the
      // question is already on screen, so the model must not restate it.
      if (hooks.isFinished() || hooks.isWaiting()) return true
      if (context.steps.length >= deps.config.modelMaxSteps) {
        hitLimit = true
        return true
      }
      return false
    },
    headers: { 'x-magpie-session': input.taskId },
    abortSignal: AbortSignal.any([hooks.signal, idle.signal]),
    timeout: {
      // No step cap: continuous output or a slow tool is not an idle model.
      firstChunkMs: idleMs,
      chunkMs: idleMs,
    },
    maxRetries: 1,
    maxOutputTokens: input.model?.maxOutput ?? deps.config.modelMaxOutputTokens,
    prepareStep: async ({ messages: stepMessages, steps = [] }) => {
      const stepTools = input.toolsForStep?.()
      const extra = stepTools ? { tools: stepTools } : {}
      const pending = await hooks.takePending()
      let before = stepMessages.length - 1
      while (before >= 0 && stepMessages[before]?.role === 'user') before -= 1
      const incoming = stepMessages[before]?.role === 'tool' ? input.images?.splice(0) ?? [] : []
      let messages = stepMessages
      if (incoming.length > 0) {
        messages = [...stepMessages, ...incoming.map(imageMessage)]
        pruneImages(messages)
      }
      const notice = warnedSteps || steps.length === 0 ? null : stepNotice(deps.config.modelMaxSteps - steps.length)
      if (notice !== null) {
        warnedSteps = true
        messages = [...messages, { role: 'user', content: notice }]
      }
      if (budget) {
        const shrunk = await budget.shrink(messages, pending, hooks.signal)
        if (shrunk.folded) input.onShrink?.()
        return { ...extra, messages: shrunk.messages }
      }
      if (pending.length === 0) return pendingOrUndefined(messages, stepMessages, stepTools, extra)
      return { ...extra, messages: [...messages, ...pending] }
    },
  })

  let reasoningSince: number | null = null
  const endReasoning = async (): Promise<void> => {
    if (reasoningSince === null) return
    const took = Date.now() - reasoningSince
    reasoningSince = null
    await hooks.reasoningEnd(took)
  }
  try {
    for await (const part of result.fullStream) {
      switch (part.type) {
        case 'reasoning-start':
          reasoningSince = Date.now()
          break
        case 'reasoning-delta':
          if (part.text) {
            reasoningSince ??= Date.now()
            await hooks.reasoningToken(part.text)
          }
          break
        case 'reasoning-end':
          await endReasoning()
          break
        case 'start-step':
          stepIndex += 1
          await endReasoning()
          clearHeaderTimer()
          if (wroteText) {
            await hooks.assistantToken('\n\n')
            wroteText = false
          }
          break
        case 'finish-step':
          if (part.usage && (part.usage.inputTokens ?? 0) + (part.usage.outputTokens ?? 0) > 0) {
            usageReported = true
            const step = {
              inputTokens: part.usage.inputTokens ?? 0,
              outputTokens: part.usage.outputTokens ?? 0,
              cachedInputTokens: part.usage.inputTokenDetails?.cacheReadTokens ?? 0,
              cacheWriteTokens: part.usage.inputTokenDetails?.cacheWriteTokens ?? 0,
            }
            usage = {
              input: usage.input + step.inputTokens,
              output: usage.output + step.outputTokens,
              cachedInput: usage.cachedInput + step.cachedInputTokens,
              cacheWrite: usage.cacheWrite + step.cacheWriteTokens,
            }
            if (stepIndex <= 1) {
              wroteShard = true
              input.onUsage?.('first', step)
            }
            else {
              follow ??= { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheWriteTokens: 0 }
              follow.inputTokens += step.inputTokens
              follow.outputTokens += step.outputTokens
              follow.cachedInputTokens += step.cachedInputTokens
              follow.cacheWriteTokens += step.cacheWriteTokens
            }
          }
          // The next request starts now; time it until its first chunk.
          armHeaderTimer()
          break
        case 'text-delta':
          await endReasoning()
          if (part.text) {
            wroteText = true
            await hooks.assistantToken(part.text)
          }
          break
        case 'finish':
          if (!usageReported) {
            usage = {
              input: part.totalUsage?.inputTokens ?? 0,
              output: part.totalUsage?.outputTokens ?? 0,
              cachedInput: part.totalUsage?.inputTokenDetails?.cacheReadTokens ?? 0,
              cacheWrite: part.totalUsage?.inputTokenDetails?.cacheWriteTokens ?? 0,
            }
            usageReported = usage.input + usage.output + usage.cachedInput > 0
            if (usageReported && !wroteShard) {
              wroteShard = true
              input.onUsage?.('first', { inputTokens: usage.input, outputTokens: usage.output, cachedInputTokens: usage.cachedInput, cacheWriteTokens: usage.cacheWrite })
            }
          }
          break
        case 'abort': {
          if (/timeout/i.test(part.reason ?? '')) {
            throw new Error('模型太久没回话，先停了下来；点“接着做”会从这儿继续，不用重打。')
          }
          throw new Error('model stream aborted')
        }
        case 'error': {
          const error = part.error instanceof Error ? part.error : new Error(String(part.error))
          // Reasoning models occasionally spend the whole output budget on reasoning
          // and answer nothing; one silent retry usually gets a real turn.
          if (!input.retried && /empty reply|answered nothing/i.test(error.message)) {
            await new Promise((resolve) => setTimeout(resolve, 1_500))
            return runTurn({ ...input, retried: true })
          }
          throw error
        }
        default:
          break
      }
    }
  } catch (error) {
    const status = (error as { status?: number; statusCode?: number } | undefined)?.status ?? (error as { statusCode?: number } | undefined)?.statusCode
    if (!input.withoutMarks && status === 400 && /cache_control|ttl/i.test(`${error instanceof Error ? error.message : ''} ${(error as { responseBody?: string }).responseBody ?? ''}`) && target.cacheControl === 'explicit') {
      disableMarks(target)
      const prompt = stripMarks([{ role: 'user', content: input.prompt }] as ModelMessage[])[0]!
      return runTurn({
        ...input,
        prelude: stripMarks(input.prelude ?? []),
        history: stripMarks(input.history),
        prompt: prompt.content as UserContent,
        withoutMarks: true,
      })
    }
    throw error
  } finally {
    flushFollow()
    await endReasoning()
    clearTimeout(headerTimer)
  }

  return { status: 'done', hitLimit, usageReported, usage: { inputTokens: usage.input, outputTokens: usage.output, cachedInputTokens: usage.cachedInput } }
}

export interface QuickInput {
  deps: AgentDeps
  model?: ChatTarget
  system: string
  messages: ModelMessage[]
  signal: AbortSignal
  onText(text: string): void
  /** Output cap and thinking for the caller; fast replies keep the defaults. */
  maxOutputTokens?: number
  reasoning?: 'none' | 'low' | 'medium' | 'high'
  /** Total time without a chunk, in ms. */
  idleMs?: number
  /** Model-level retries; callers that must stay cheap pass 0. */
  maxRetries?: number
}

/**
 * One small reply while the main loop is busy: same model at low reasoning, no
 * tools. The caller parses the first line for the intent; text is forwarded as
 * it arrives so the bubble types at model speed.
 */
export async function quickStream(input: QuickInput): Promise<{ usage: { inputTokens: number; outputTokens: number; cachedInputTokens: number } }> {
  const target = input.model ?? modelFor({ config: input.deps.config }, undefined, 'agent')
  const usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 }
  const result = streamText({
    model: target.languageModel,
    system: input.system,
    messages: input.messages,
    reasoning: input.reasoning ?? 'low',
    maxOutputTokens: input.maxOutputTokens ?? 300,
    maxRetries: input.maxRetries ?? 1,
    abortSignal: input.signal,
    timeout: { firstChunkMs: input.idleMs ?? 20_000, chunkMs: input.idleMs ?? 20_000 },
  })
  for await (const part of result.fullStream) {
    if (part.type === 'text-delta' && part.text) input.onText(part.text)
    else if (part.type === 'finish-step' && part.usage) {
      usage.inputTokens += part.usage.inputTokens ?? 0
      usage.outputTokens += part.usage.outputTokens ?? 0
      usage.cachedInputTokens += part.usage.inputTokenDetails?.cacheReadTokens ?? 0
    } else if (part.type === 'abort') {
      if (/timeout/i.test(part.reason ?? '')) throw new Error('模型太久没回话，先停了下来。')
      throw new Error('model stream aborted')
    } else if (part.type === 'error') {
      throw part.error instanceof Error ? part.error : new Error(String(part.error))
    }
  }
  return { usage }
}
