import { createHash } from 'node:crypto'

/** Results these tools hand back pageable text; folding them would recurse. */
const EXEMPT: Record<string, true> = { 'file_read': true, read_help: true, 'skill_load': true }
const HEAD_CHARS = 1_500
const WRAP = 200
const DUMP_OVER = 4_096
const VISITOR_CHARS = 8_000
const FALLBACK_CHARS = 4_000
/** Fields shown as real lines instead of escaped JSON. */
const TEXT_FIELDS = ['stdout', 'stderr', 'text', 'content', 'output', 'message'] as const
/** Other fields up to this size keep the text shape. */
const SHAPE_OVERHEAD = 4_096
/** Hard ceiling for one tool result on disk and in the model's context. */
export const MAX_OUTPUT_BYTES = 2 * 1024 * 1024
const MB = `${Math.round(MAX_OUTPUT_BYTES / 1024 / 1024)} MB`
const JSON_ERROR = '[工具结果无法转成文本：'

export function isExempt(name: string): boolean {
  return EXEMPT[name] === true
}

/** End of `data` moved back to a complete UTF-8 sequence (never a lone lead byte). */
function utf8End(data: Uint8Array, end: number): number {
  let cut = end
  while (cut > 0 && (data[cut - 1]! & 0xc0) === 0x80) cut -= 1
  const lead = cut > 0 ? data[cut - 1]! : 0
  const need = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1
  return cut - 1 + need <= end ? end : Math.max(0, cut - 1)
}

function textFields(record: Record<string, unknown>): { key: string; text: string }[] {
  const found: { key: string; text: string }[] = []
  for (const key of TEXT_FIELDS) {
    const field = record[key]
    if (typeof field === 'string' && field !== '') found.push({ key, text: field })
  }
  return found
}

/** `JSON.stringify` that never throws and never returns undefined. */
function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value ?? '') ?? ''
  } catch (error) {
    return `${JSON_ERROR}${errorText(error)}]`
  }
}

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300)
}

interface Field {
  key: string
  text: string
}

interface Serialized {
  /** False when the value has no faithful text form (cycle, BigInt, function, undefined `toJSON`). */
  ok: boolean
  /** Line-shaped text for the model; for broken values the explanation sentence. */
  text: string
  /** Real source size: UTF-8 bytes for strings/buffers, JSON bytes otherwise. */
  bytes: number
  /** Full JSON form, for visitor length checks; equals `text` where that is already the form. */
  json: string
  fields: Field[]
  /** Text fields are present and every other field is small enough to keep the shape. */
  small: boolean
  /** The value after pure `{ type, value }` wrappers are peeled. */
  value: unknown
  /** Decoding alone already cut content (invalid UTF-8 expands). */
  truncated: boolean
}

const broken = (text: string): Serialized => ({ ok: false, text, bytes: Buffer.byteLength(text), json: text, fields: [], small: false, value: undefined, truncated: false })

function utf8Prefix(value: Uint8Array, limit: number): { text: string; truncated: boolean } {
  const decoded = Buffer.from(value.byteLength > limit ? value.subarray(0, utf8End(value, limit)) : value).toString('utf8')
  const over = Buffer.byteLength(decoded) > limit
  return { text: over ? truncateBytes(decoded, limit).text : decoded, truncated: value.byteLength > limit || over }
}

function isWrapper(value: unknown): value is { type?: unknown; value: unknown } {
  if (typeof value !== 'object' || value === null || Array.isArray(value) || !('value' in value)) return false
  if (!Object.keys(value).every((key) => key === 'type' || key === 'value')) return false
  const type = (value as { type?: unknown }).type
  return type === 'text' || type === 'json' || type === undefined
}

/**
 * The one pass from value to text, JSON form and honest size. Every entry
 * below reads this result instead of doing its own typeof/stringify.
 */
function serialize(input: unknown): Serialized {
  try {
    if (typeof input === 'string') return { ok: true, text: input, bytes: Buffer.byteLength(input), json: input, fields: [], small: true, value: input, truncated: false }
    if (input instanceof Uint8Array) {
      const prefix = utf8Prefix(input, MAX_OUTPUT_BYTES)
      return { ok: true, text: prefix.text, bytes: input.byteLength, json: prefix.text, fields: [], small: true, value: input, truncated: prefix.truncated }
    }
    const seen = new Set<object>()
    let value = input
    while (isWrapper(value)) {
      if (seen.has(value)) return broken(`${JSON_ERROR}循环的 { type, value } 包装]`)
      seen.add(value)
      value = value.value
    }
    if (typeof value === 'string') return { ok: true, text: value, bytes: Buffer.byteLength(value), json: value, fields: [], small: true, value, truncated: false }
    if (value instanceof Uint8Array) {
      const prefix = utf8Prefix(value, MAX_OUTPUT_BYTES)
      return { ok: true, text: prefix.text, bytes: value.byteLength, json: prefix.text, fields: [], small: true, value, truncated: prefix.truncated }
    }
    if (typeof value === 'object' && value !== null) {
      const json = safeJson(value)
      if (json === '') return broken(`${JSON_ERROR}结果没有文本形式]`)
      if (json.startsWith(JSON_ERROR)) return broken(json)
      const record = value as Record<string, unknown>
      const fields = textFields(record)
      if (fields.length > 0) {
        const rest: Record<string, unknown> = { ...record }
        for (const field of fields) delete rest[field.key]
        const restJson = safeJson(rest)
        const small = restJson !== '' && !restJson.startsWith(JSON_ERROR) && Buffer.byteLength(restJson) <= SHAPE_OVERHEAD
        if (small) return { ok: true, text: fields.map((field) => field.text).join('\n'), bytes: Buffer.byteLength(json), json, fields, small, value, truncated: false }
        return { ok: true, text: json, bytes: Buffer.byteLength(json), json, fields, small: false, value, truncated: false }
      }
      return { ok: true, text: json, bytes: Buffer.byteLength(json), json, fields, small: false, value, truncated: false }
    }
    const json = safeJson(value)
    if (json === '') return broken(`${JSON_ERROR}结果没有文本形式]`)
    if (json.startsWith(JSON_ERROR)) return broken(json)
    return { ok: true, text: json, bytes: Buffer.byteLength(json), json, fields: [], small: true, value, truncated: false }
  } catch (error) {
    return broken(`${JSON_ERROR}${errorText(error)}]`)
  }
}

/** `stdout`/`text`/`content` bodies are shown as real lines, not JSON escapes. */
export function asText(value: unknown): string {
  return serialize(value).text
}

/** `limit`-byte prefix, cut on a character boundary. */
export function truncateBytes(text: string, limit = MAX_OUTPUT_BYTES): { text: string; bytes: number; truncated: boolean } {
  const bytes = Buffer.byteLength(text)
  if (bytes <= limit) return { text, bytes, truncated: false }
  let low = 0
  let high = Math.min(text.length, limit)
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (Buffer.byteLength(text.slice(0, mid)) <= limit) low = mid
    else high = mid - 1
  }
  // Never split a surrogate pair.
  let cut = low
  const code = text.charCodeAt(cut - 1)
  if (cut > 0 && code >= 0xd800 && code <= 0xdbff) cut -= 1
  return { text: text.slice(0, cut), bytes, truncated: true }
}

interface Bounded {
  text: string
  /** Real size of the source, not of the cut prefix. */
  bytes: number
  truncated: boolean
}

/** A whole result as bounded text; typed arrays are decoded only up to a safe cut. */
export function boundedText(value: unknown, limit = MAX_OUTPUT_BYTES): Bounded {
  const serialized = serialize(value)
  const cut = truncateBytes(serialized.text, limit)
  return { text: cut.text, bytes: serialized.bytes, truncated: serialized.truncated || serialized.bytes > limit || cut.truncated }
}

export function foldFileName(callId: string, toolName: string): string {
  const clean = callId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40)
  const tail = callId.length > 40 ? `-${createHash('sha1').update(callId).digest('hex').slice(0, 8)}` : ''
  const tool = toolName.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 20)
  return `tool-${tool}-${clean}${tail}.txt`
}

/** True for anything already carrying a fold pointer or a visitor truncation. */
export function isFoldedValue(value: unknown): boolean {
  const text = typeof value === 'string' ? value : value instanceof Uint8Array ? Buffer.from(value).toString('utf8') : typeof value === 'object' && value !== null && 'value' in value ? String((value as { value: unknown }).value) : ''
  return text.startsWith('[旧工具结果已折叠')
    || text.includes('[完整输出在 .work/context/')
    || text.includes('…[已截断，共 ')
    || text.includes('[完整输出被截断')
}

/** Soft-wraps very long single lines so `file_read` can page through them. */
function wrapped(text: string): string[] {
  const out: string[] = []
  for (const line of text.split('\n')) {
    if (line.length <= WRAP) {
      out.push(line)
      continue
    }
    for (let at = 0; at < line.length; ) {
      let end = Math.min(at + WRAP, line.length)
      const code = line.charCodeAt(end - 1)
      if (end < line.length && code >= 0xd800 && code <= 0xdbff) end -= 1
      out.push(line.slice(at, end))
      at = end
    }
  }
  return out
}

export interface Folded {
  value: string
  lines: number
}

/** The first `HEAD_CHARS` of the body, never splitting a UTF-16 pair badly. */
function headOf(lines: string[]): string {
  let head = ''
  let used = 0
  for (const line of lines) {
    if (used + line.length + 1 > HEAD_CHARS) break
    head += `${line}\n`
    used += line.length + 1
  }
  return head
}

export type FoldWrite = (relative: string, content: string) => Promise<unknown>

const cutNote = (bytes: number): string => `[已截断：原 ${bytes} 字节，只留前 ${MB}，后半段没有保存]`

/**
 * Writes a big tool result to `.work/context/tool-<tool>-<callId>.txt` and
 * returns the first 1.5k plus a pointer. The file has real newlines (and soft
 * wraps) so `file_read` with offset/limit can walk it.
 */
export async function foldOutput(value: unknown, write: FoldWrite, callId: string, toolName: string): Promise<Folded> {
  const serialized = serialize(value)
  const first = truncateBytes(serialized.text, MAX_OUTPUT_BYTES)
  const name = foldFileName(callId, toolName)
  const relative = `.work/context/${name}`
  const build = (text: string, truncated: boolean): { file: string; value: string; lines: number } => {
    const lines = wrapped(text)
    const note = truncated ? cutNote(serialized.bytes) : ''
    const head = `# ${toolName} 的输出，共 ${lines.length} 行；文件 ${relative}\n`
    const file = `${head}${lines.join('\n')}\n${note === '' ? '' : `${note}\n`}`
    const pointer = `[完整输出在 ${relative}，共 ${lines.length} 行${note === '' ? '' : `；${note}`}；用 file_read(path, offset, limit) 翻页]`
    return { file, value: `${headOf(lines)}${pointer}`, lines: lines.length }
  }
  let built = build(first.text, serialized.truncated || serialized.bytes > MAX_OUTPUT_BYTES || first.truncated)
  if (Buffer.byteLength(built.file) > MAX_OUTPUT_BYTES) {
    const over = Buffer.byteLength(built.file) - MAX_OUTPUT_BYTES
    const cut = truncateBytes(first.text, Math.max(1, Buffer.byteLength(first.text) - over - 256))
    built = build(cut.text, true)
  }
  await write(relative, built.file)
  return { value: built.value, lines: built.lines }
}

/** Fold, or degrade to an inline truncation when the disk is unavailable. */
export async function foldOrInline(value: unknown, write: FoldWrite, callId: string, toolName: string): Promise<string> {
  try {
    return (await foldOutput(value, write, callId, toolName)).value
  } catch (error) {
    console.warn('[tool-output] fold failed', error)
    try {
      const bounded = boundedText(value)
      let cut = FALLBACK_CHARS
      const code = bounded.text.charCodeAt(cut - 1)
      if (code >= 0xd800 && code <= 0xdbff) cut -= 1
      return `${bounded.text.slice(0, cut)}\n[完整输出被截断，未能写入 .work/context，共 ${bounded.bytes} 字节]`
    } catch (nested) {
      return `${JSON_ERROR}${errorText(nested)}]`
    }
  }
}

/**
 * The 2 MB ceiling for results that do not fold: a single small-sibling text
 * field keeps its object shape and is cut by JSON byte size, everything else
 * (and every byte array) becomes bounded text.
 */
export function capResult(value: unknown): unknown {
  try {
    const serialized = serialize(value)
    if (!serialized.ok) return serialized.text
    const isBytes = serialized.value instanceof Uint8Array
    if (!isBytes && serialized.bytes <= MAX_OUTPUT_BYTES) return serialized.value
    const note = cutNote(serialized.bytes)
    const room = MAX_OUTPUT_BYTES - Buffer.byteLength(note) - 1
    if (isBytes) {
      if (!serialized.truncated && serialized.bytes <= MAX_OUTPUT_BYTES && Buffer.byteLength(serialized.text) <= MAX_OUTPUT_BYTES) return serialized.text
      return `${truncateBytes(serialized.text, room).text}\n${note}`
    }
    if (serialized.bytes > MAX_OUTPUT_BYTES && serialized.small && serialized.fields.length > 0) {
      if (serialized.fields.length === 1) {
        const field = serialized.fields[0]!
        const record = serialized.value as Record<string, unknown>
        const build = (length: number): Record<string, unknown> => {
          let cut = length
          const code = field.text.charCodeAt(cut - 1)
          if (cut > 0 && code >= 0xd800 && code <= 0xdbff) cut -= 1
          return { ...record, [field.key]: `${field.text.slice(0, cut)}\n${note}` }
        }
        let low = 0
        let high = field.text.length
        while (low < high) {
          const mid = Math.ceil((low + high) / 2)
          if (Buffer.byteLength(safeJson(build(mid))) <= MAX_OUTPUT_BYTES) low = mid
          else high = mid - 1
        }
        const built = build(low)
        if (Buffer.byteLength(safeJson(built)) <= MAX_OUTPUT_BYTES) return built
      }
      return `${truncateBytes(serialized.text, room).text}\n${note}`
    }
    return `${truncateBytes(serialized.json, room).text}\n${note}`
  } catch (error) {
    return `${JSON_ERROR}${errorText(error)}]`
  }
}

/** Visitor turns keep the object shape while it fits; only long text is cut. */
export function inlineVisitor(value: unknown): unknown {
  try {
    const serialized = serialize(value)
    if (!serialized.ok) return serialized.text
    const isBytes = serialized.value instanceof Uint8Array
    if (isBytes) {
      if (!serialized.truncated && serialized.text.length <= VISITOR_CHARS && serialized.bytes <= MAX_OUTPUT_BYTES) return serialized.text
      return cutAtChars(serialized.text, serialized.text.length)
    }
    if (serialized.json.length <= VISITOR_CHARS && serialized.bytes <= MAX_OUTPUT_BYTES) return serialized.value
    if (serialized.text.length > VISITOR_CHARS) return cutAtChars(serialized.text, serialized.text.length)
    return cutAtChars(serialized.json, serialized.json.length)
  } catch (error) {
    return `${JSON_ERROR}${errorText(error)}]`
  }
}

function cutAtChars(text: string, total: number): string {
  let end = Math.min(VISITOR_CHARS, text.length)
  const code = text.charCodeAt(end - 1)
  if (end < text.length && code >= 0xd800 && code <= 0xdbff) end -= 1
  if (end >= text.length && total === text.length) return text
  return `${text.slice(0, end)}…[已截断，共 ${total} 字]`
}

/** The `.work/context/<file>` a folded output points at, if any. */
export function foldPointer(value: unknown): string | undefined {
  const text = typeof value === 'string' ? value : typeof value === 'object' && value !== null && 'value' in value ? String((value as { value: unknown }).value) : ''
  return text.match(/完整(?:输出|内容)在 (\.work\/context\/[^，\]]+)/)?.[1]
}

export function shouldFold(name: string, value: unknown, visitor: boolean): boolean {
  if (visitor || isExempt(name)) return false
  try {
    return serialize(value).bytes > DUMP_OVER
  } catch {
    return false
  }
}
