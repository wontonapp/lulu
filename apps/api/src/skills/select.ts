export interface SkillLine {
  id: string
  line: string
  keywords?: readonly string[]
}

export interface SkillSection {
  /** False when nothing scores; the caller omits the section entirely. */
  text: string
  ids: string[]
  /** The entries behind `ids`, for callers that render their own section. */
  picked: SkillLine[]
  pointer: boolean
}

const HEADER = '## 本轮技能'
const POINTER = '- 更多：用 skill_list 看全部'
const MAX_LINES = 3
const LINE_MAX = 116
const BUDGET = 360
const STOP = new Set('怎么 什么 可以 需要 帮我 一下 这个 我们 一个 这份 用用 行行 吗吗 多少 时候 现在 今天 明天 后天 昨天 一会儿 先先'.split(' '))

function tokens(text: string): Set<string> {
  const out = new Set<string>()
  const lower = text.normalize('NFKC').toLowerCase()
  for (const word of lower.match(/[a-z0-9]+(?:-[a-z0-9]+)+|[a-z0-9]+/g) ?? []) out.add(word)
  const cjk = (lower.match(/[\u3400-\u9fff]/gu) ?? []).join('')
  for (let i = 0; i + 1 < cjk.length; i += 1) {
    const pair = cjk.slice(i, i + 2)
    if (!STOP.has(pair)) out.add(pair)
  }
  return out
}

/** Bigger is more specific; 2 is the floor for a guess worth showing. */
export function score(entry: SkillLine, text: string): number {
  const words = tokens(text)
  const id = entry.id.toLowerCase()
  const line = entry.line.toLowerCase()
  const keywords = (entry.keywords ?? []).map((word) => word.toLowerCase()).filter((word) => word.length >= 2)
  const flat = text.normalize('NFKC').toLowerCase()
  let total = 0
  if (words.has(id)) total += 20
  for (const word of words) {
    if (word.length >= 3 && id.includes(word)) total += 8
    if (word.length >= 2 && line.includes(word)) total += 1
  }
  for (const keyword of keywords) if (flat.includes(keyword)) total += 10
  return total
}

/** A line keeps a complete trigger sentence; only a line longer than the cap gets an ellipsis. */
function clipped(id: string, line: string): string {
  const text = `- ${id}：${line}`
  return text.length > LINE_MAX ? `${text.slice(0, LINE_MAX - 1)}…` : text
}

/**
 * Three whole lines at most. Anything that does not fit is dropped whole, and
 * whenever a hit is not shown the section points at skill_list.
 */
export function selectSkills(entries: readonly SkillLine[], query: string): SkillSection {
  const hits = entries
    .map((entry) => ({ entry, value: score(entry, query) }))
    .filter((hit) => hit.value >= 2)
    .sort((left, right) => right.value - left.value || (left.entry.id < right.entry.id ? -1 : 1))
  if (hits.length === 0) return { text: '', ids: [], picked: [], pointer: false }

  const lines: string[] = []
  const picked: SkillLine[] = []
  let used = HEADER.length
  for (const hit of hits.slice(0, MAX_LINES)) {
    const text = clipped(hit.entry.id, hit.entry.line)
    // Reserve the pointer whenever hits will remain unlisted.
    const remaining = hits.length > lines.length + 1
    const reserve = remaining ? POINTER.length + 1 : 0
    if (used + 1 + text.length + reserve > BUDGET) break
    lines.push(text)
    picked.push(hit.entry)
    used += 1 + text.length
  }
  const pointer = hits.length > lines.length
  const all = pointer ? [...lines, POINTER] : lines
  return {
    text: [HEADER, ...all].join('\n'),
    ids: lines.map((line) => line.slice(2, line.indexOf('：'))),
    picked,
    pointer,
  }
}

export const PLACEHOLDER = `${HEADER}\n（同上一轮）`

export /** Marks a repeat only when the previous window entry is the same section. */
function repeatOr(section: SkillSection, previous: string | null): string {
  return previous !== null && previous === section.text ? PLACEHOLDER : section.text
}

export function isPlaceholder(text: string): boolean {
  return text.trim() === PLACEHOLDER
}
