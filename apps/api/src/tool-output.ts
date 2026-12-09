import { createHash } from 'node:crypto'

/** Results these tools hand back pageable text; folding them would recurse. */
const EXEMPT: Record<string, true> = { 'file_read': true, read_help: true, 'skill_load': true }
const HEAD_CHARS = 1_500
const WRAP = 200
const DUMP_OVER = 4_096
const VISITOR_CHARS = 8_000
const FALLBACK_CHARS = 4_000

export function isExempt(name: string): boolean {
  return EXEMPT[name] === true
}

/** `stdout`/`text`/`content` bodies are shown as real lines, not JSON escapes. */
export function asText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'object' && value !== null && !Array.isArray(value) && 'value' in value) {
    const type = (value as { type?: unknown }).type
    if (type === 'text' || type === 'json' || type === undefined) return asText((value as { value: unknown }).value)
  }
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const record = value as Record<string, unknown>
    const picked: string[] = []
    for (const key of ['stdout', 'stderr', 'text', 'content', 'output', 'message']) {
      const field = record[key]
      if (typeof field === 'string' && field !== '') picked.push(field)
    }
    if (picked.length > 0) return picked.join('\n')
  }
  return JSON.stringify(value ?? '', null, 2)
}

/** Stable, filesystem-safe name; long call ids keep a short hash suffix. */
export function foldFileName(callId: string, toolName: string): string {
  const clean = callId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40)
  const tail = callId.length > 40 ? `-${createHash('sha1').update(callId).digest('hex').slice(0, 8)}` : ''
  const tool = toolName.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 20)
  return `tool-${tool}-${clean}${tail}.txt`
}

/** True for anything already carrying a fold pointer or a visitor truncation. */
export function isFoldedValue(value: unknown): boolean {
  const text = typeof value === 'string' ? value : typeof value === 'object' && value !== null && 'value' in value ? String((value as { value: unknown }).value) : ''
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
    for (let at = 0; at < line.length; at += WRAP) out.push(line.slice(at, at + WRAP))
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

/**
 * Writes a big tool result to `.work/context/tool-<tool>-<callId>.txt` and
 * returns the first 1.5k plus a pointer. The file has real newlines (and soft
 * wraps) so `file_read` with offset/limit can walk it.
 */
export async function foldOutput(value: unknown, write: FoldWrite, callId: string, toolName: string): Promise<Folded> {
  const lines = wrapped(asText(value))
  const name = foldFileName(callId, toolName)
  const relative = `.work/context/${name}`
  await write(relative, `# ${toolName} 的完整输出，共 ${lines.length} 行\n${lines.join('\n')}\n`)
  return {
    value: `${headOf(lines)}[完整输出在 ${relative}，共 ${lines.length} 行；用 file_read(path, offset, limit) 翻页]`,
    lines: lines.length,
  }
}

/** Fold, or degrade to an inline truncation when the disk is unavailable. */
export async function foldOrInline(value: unknown, write: FoldWrite, callId: string, toolName: string): Promise<string> {
  try {
    return (await foldOutput(value, write, callId, toolName)).value
  } catch (error) {
    console.warn('[tool-output] fold failed', error)
    return `${asText(value).slice(0, FALLBACK_CHARS)}\n[完整输出被截断，未能写入 .work/context，共 ${asText(value).length} 字]`
  }
}

/** Visitor turns keep the object shape while it fits; only long text is cut. */
export function inlineVisitor(value: unknown): unknown {
  const text = asText(value)
  if (text.length <= VISITOR_CHARS) return value
  return `${text.slice(0, VISITOR_CHARS)}\n…[已截断，共 ${text.length} 字]`
}

/** The `.work/context/<file>` a folded output points at, if any. */
export function foldPointer(value: unknown): string | undefined {
  const text = typeof value === 'string' ? value : typeof value === 'object' && value !== null && 'value' in value ? String((value as { value: unknown }).value) : ''
  return text.match(/完整(?:输出|内容)在 (\.work\/context\/[^，\]]+)/)?.[1]
}

export function shouldFold(name: string, value: unknown, visitor: boolean): boolean {
  if (visitor || isExempt(name)) return false
  return asText(value).length > DUMP_OVER
}
