const SENSITIVE_KEY = /authorization|cookie|token|secret|password|api[_-]?key|authcode|credential/i
const TOKEN_PATTERN = /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|\b(?:gh[pousr]_|sk-|xox[baprs]-)[A-Za-z0-9_-]{8,}|\bya29\.[A-Za-z0-9._-]{20,}|\bAIza[0-9A-Za-z_-]{30,}|\b(?:AKIA|ASIA)[0-9A-Z]{16}/g
const PATH_PATTERN = /(?:\/home\/(?:\.|[^/\s]+)\/|\/Users\/[^/\s]+\/|\/private\/|\/tmp\/|\/var\/|\/opt\/|\/etc\/|\/root\/|[A-Za-z]:\\Users\\[^\\\s]+\\)/g
const SENSITIVE_JSON = /("(?:authorization|cookie|set-cookie|token|access_token|refresh_token|id_token|secret|client_secret|password|api[_-]?key|authcode|x-api-key)"\s*:\s*")[^"]*(")/gi
const SENSITIVE_HEADER = /\b(authorization|cookie|set-cookie|x-api-key)\s*:\s*[^\n\r]+/gi
const SENSITIVE_PAIR = /\b([A-Za-z_]*(?:token|secret|password|passwd|api[_-]?key|cookie|auth)[A-Za-z_]*)\s*=\s*[^\s,;&]+/gi


function variants(out: Set<string>, value: string): void {
  if (value.trim().length < 4) return
  out.add(value)
  out.add(encodeURIComponent(value))
  out.add(Buffer.from(value).toString('base64'))
  out.add(Buffer.from(value).toString('base64url'))
  out.add(JSON.stringify(value).slice(1, -1))
}

export function collectNeedles(values: Iterable<string>, ...snapshots: Iterable<string>[]): string[] {
  const out = new Set<string>()
  for (const value of values) variants(out, value)
  for (const snapshot of snapshots) for (const value of snapshot) if (typeof value === 'string') variants(out, value)
  return [...out].sort((a, b) => b.length - a.length)
}

interface SecretFields {
  values?: Record<string, string>
  tokens?: unknown
  clientInformation?: unknown
  codeVerifier?: unknown
}

function field(source: SecretFields, name: keyof SecretFields): unknown {
  const value = source[name]
  if (typeof value !== 'function') return value
  try {
    return (value as () => unknown).call(source)
  } catch {
    return undefined
  }
}

/**
 * Every secret an OAuth provider or a stored OAuth row can hold, in all forms
 * callers need. `token_type`/`scope` stay out so ordinary words survive.
 */
export function extractSecrets(source: SecretFields | undefined): string[] {
  if (!source) return []
  const tokens = field(source, 'tokens') as Record<string, unknown> | undefined
  const client = field(source, 'clientInformation') as { client_secret?: string } | undefined
  const verifier = field(source, 'codeVerifier')
  const out = [
    tokens?.access_token,
    tokens?.refresh_token,
    tokens?.id_token,
    client?.client_secret,
    verifier,
    ...Object.values(source.values ?? {}),
  ]
  return out.filter((value): value is string => typeof value === 'string' && value !== '')
}

export function redactText(text: string, needles: string[]): string {
  let out = text
  for (const needle of needles) out = out.split(needle).join('[REDACTED]')
  return out.replace(TOKEN_PATTERN, '[REDACTED]')
}

function walk(value: unknown, needles: string[], depth: number, limit: number, pastLimit: unknown): unknown {
  if (depth > limit) return pastLimit
  if (typeof value === 'string') return redactText(value, needles)
  if (Array.isArray(value)) return value.map((item) => walk(item, needles, depth + 1, limit, pastLimit))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [
      redactText(key, needles),
      SENSITIVE_KEY.test(key) && typeof inner === 'string' ? '[REDACTED]' : walk(inner, needles, depth + 1, limit, pastLimit),
    ]))
  }
  return value
}

/** Tool schemas keep their shape; a pathological branch is cut to an object. */
export function redactSchema(value: unknown, needles: string[]): unknown {
  return walk(value, needles, 0, 24, { type: 'object', additionalProperties: true })
}

/** Tool data keeps its values; a pathological branch is cut to a marker. */
export function redactData(value: unknown, needles: string[]): unknown {
  return walk(value, needles, 0, 12, '[TRUNCATED]')
}

export function redactJson(value: unknown, needles: string[], max: number): unknown {
  const redacted = redactData(value, needles)
  if (JSON.stringify(redacted).length <= max) return redacted
  return { truncated: true, text: JSON.stringify(redacted).slice(0, max) }
}

/** Whole-value scrub for step text: secrets first, then host paths, then a hard cap. */
export function sanitizeText(text: string, needles: string[], max = 2_000): string {
  let out = text.replace(SENSITIVE_JSON, '$1[REDACTED]$2').replace(SENSITIVE_HEADER, '$1: [REDACTED]')
  out = out.replace(SENSITIVE_PAIR, '$1=[REDACTED]')
  out = redactText(out, needles).replace(PATH_PATTERN, '')
  return out.length <= max ? out : out.slice(0, max)
}

export function sanitizeTail(text: string, needles: string[], max: number): string {
  const clean = sanitizeText(text, needles, Number.MAX_SAFE_INTEGER)
  return clean.length <= max ? clean : clean.slice(-max)
}

export function sanitizeJson(value: unknown, needles: string[], max: number): unknown {
  const redacted = redactData(value, needles)
  const text = JSON.stringify(redacted).replace(SENSITIVE_JSON, '$1[REDACTED]$2').replace(PATH_PATTERN, '')
  if (text.length <= max) return JSON.parse(text) as unknown
  return { truncated: true, text: text.slice(0, max) }
}
