import { withUpstreamTag } from '@cellar/shared'

/** The AI SDK's APICallError keeps the status and the raw body apart from `message`, which only carries the provider's sentence. */
function upstreamCode(error: unknown): string | null {
  const body = (error as { responseBody?: unknown } | null)?.responseBody
  if (typeof body !== 'string') return null
  try {
    const parsed = JSON.parse(body) as { error?: { type?: unknown; code?: unknown }; type?: unknown; code?: unknown }
    const nested = parsed.error
    for (const value of [nested?.type, nested?.code, parsed.type, parsed.code]) {
      if (typeof value === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(value)) return value
    }
  } catch {
    // Not JSON: no code.
  }
  return null
}

/** The failure text stored for a round: the error's message, tagged with the upstream HTTP status and error code when it has them, at most `max` characters with the tag kept. */
export function failureText(error: unknown, max = 2_000): string {
  const message = error instanceof Error ? error.message : String(error)
  const source = error as { status?: unknown; statusCode?: unknown } | null
  const status = [source?.status, source?.statusCode].find((value): value is number => typeof value === 'number' && value >= 100 && value < 600)
  return withUpstreamTag(message, status, upstreamCode(error), max)
}
