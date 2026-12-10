import { generateText } from 'ai'

import type { ChatTarget } from './magpie.js'

export type VisionState = boolean | 'unavailable'

// 16x16: some gateways reject 1x1 as below their minimum image size.
export const RED_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGO8IyLCQApgIkn1qIZRDUNKAwBPPQEk9Gy6AQAAAABJRU5ErkJggg==',
  'base64',
)
const UNAVAILABLE_MS = 60_000

interface Probe {
  value: VisionState
  at: number
  pending?: Promise<VisionState>
}

const probes = new Map<string, Probe>()

/** A changed model choice may resolve to a different model under the same key. */
export function forgetVisionProbes(): void {
  for (const key of probes.keys()) if (key.startsWith('own:')) probes.delete(key)
}

function statusOf(error: unknown): number | undefined {
  const value = error as { status?: number; statusCode?: number } | undefined
  return value?.status ?? value?.statusCode
}

/** A 4xx image refusal means "cannot see", not "try again every step". */
function refused(error: unknown): boolean {
  const status = statusOf(error)
  if (status === 400 || status === 415 || status === 422) return true
  const text = error instanceof Error ? error.message : String(error)
  return /image|media|multimodal|vision/i.test(text) && /not support|invalid|unsupported/i.test(text)
}

/**
 * One real request per model: a truthy answer or an image refusal is cached;
 * transport failures cool down for a minute. `cached` comes from the BYOK
 * store, `save` writes a definitive answer back.
 */
export function canSeeImages(target: ChatTarget, input: { cached?: boolean; save?: (value: boolean) => void } = {}): Promise<VisionState> {
  if (input.cached !== undefined) return Promise.resolve(input.cached)
  const key = `${target.source}:${target.model}`
  const now = Date.now()
  const previous = probes.get(key)
  if (previous?.pending) return previous.pending
  if (previous && (previous.value === true || previous.value === false || now - previous.at < UNAVAILABLE_MS)) return Promise.resolve(previous.value)

  const pending = generateText({
    model: target.languageModel,
    messages: [{ role: 'user', content: [{ type: 'text', text: '这张图是什么颜色？只回颜色两个字。' }, { type: 'file', mediaType: 'image/png', data: { type: 'data', data: RED_PNG } }] }],
    maxOutputTokens: 64,
    reasoning: 'none',
    maxRetries: 0,
    abortSignal: AbortSignal.timeout(20_000),
  })
    .then((result): VisionState => (/红|red/i.test(result.text) ? true : false))
    .catch((error: unknown): VisionState => (refused(error) ? false : 'unavailable'))
    .then((value) => {
      probes.set(key, { value, at: Date.now() })
      if (value !== 'unavailable') input.save?.(value)
      return value
    })
  probes.set(key, { value: 'unavailable', at: now, pending })
  return pending
}
