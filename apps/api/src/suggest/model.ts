import type { ApiConfig } from '../config.js'
import { quickStream } from '../agent.js'
import { modelFor } from '../magpie.js'
import type { UsageLedger } from '../usage.js'
import type { UsagePurpose } from '@cellar/shared'

export type SuggestFailure = 'timeout' | 'model_failed' | 'bad_json'

export class SuggestModelError extends Error {
  readonly category: SuggestFailure

  constructor(category: SuggestFailure, message: string) {
    super(message)
    this.category = category
  }
}

export interface SuggestModelInput {
  userId: string
  taskId: string
  purpose: Extract<UsagePurpose, 'predict_followup' | 'predict_autocomplete'>
  system: string
  user: string
  maxTokens: number
  timeoutMs: number
  signal: AbortSignal
}

function parseJson(text: string): unknown {
  const unfenced = text.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '')
  const start = unfenced.indexOf('{')
  const end = unfenced.lastIndexOf('}')
  if (start < 0 || end <= start) throw new SuggestModelError('bad_json', 'the model returned no JSON object')
  try {
    return JSON.parse(unfenced.slice(start, end + 1))
  } catch {
    throw new SuggestModelError('bad_json', 'the model returned broken JSON')
  }
}

/**
 * One short platform-paid JSON reply. The platform model pays, the call is
 * capped and timed out, and the usage row carries the purpose so callers can
 * see what suggestions cost without charging the user's points.
 */
export async function completeJson<T>(deps: { config: ApiConfig; usage: UsageLedger }, input: SuggestModelInput): Promise<T> {
  const target = modelFor({ config: deps.config }, undefined, 'agent')
  const outer = new AbortController()
  const abort = (): void => outer.abort()
  input.signal.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(() => outer.abort(new SuggestModelError('timeout', 'the model took too long')), input.timeoutMs)
  let text = ''
  try {
    const { usage } = await quickStream({
      deps: { config: deps.config },
      model: target,
      system: input.system,
      messages: [{ role: 'user', content: input.user }],
      signal: outer.signal,
      onText: (chunk) => {
        text += chunk
      },
      maxOutputTokens: input.maxTokens,
      reasoning: 'none',
      idleMs: input.timeoutMs,
      maxRetries: 0,
    })
    if (input.signal.aborted) throw new SuggestModelError('timeout', 'cancelled')
    deps.usage.record({
      userId: input.userId,
      purpose: input.purpose,
      source: target.source,
      inputTokens: usage.inputTokens,
      cachedInputTokens: usage.cachedInputTokens,
      outputTokens: usage.outputTokens,
      taskId: input.taskId,
      billed: false,
      estimated: usage.inputTokens + usage.outputTokens === 0,
    })
    return parseJson(text) as T
  } catch (error) {
    if (error instanceof SuggestModelError) throw error
    if (outer.signal.aborted) {
      throw new SuggestModelError('timeout', 'the model took too long')
    }
    throw new SuggestModelError('model_failed', error instanceof Error ? error.message : String(error))
  } finally {
    clearTimeout(timer)
    input.signal.removeEventListener('abort', abort)
  }
}
