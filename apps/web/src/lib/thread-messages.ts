import { humanizePreviewLinks } from '@cellar/shared'
import type { ThreadMessageLike } from '@assistant-ui/react'

import type { TaskView, TurnPart } from './task-view'

type Part = Exclude<ThreadMessageLike['content'], string>[number]

import type { ProcessData } from '@/features/chat/process-group'

type ProcessPart = { type: 'data-process'; data: ProcessData }

export interface AnswerSource {
  title: string
  url: string
}
type SourcesPart = { type: 'data-sources'; data: { sources: AnswerSource[] } }

function toPart(part: TurnPart, view: TaskView): Part {
  switch (part.kind) {
    case 'text':
      return { type: 'text', text: humanizePreviewLinks(part.text) }
    case 'reasoning':
      return { type: 'data-reasoning', data: part }
    case 'summary':
      return { type: 'data-summary', data: { ...part, text: humanizePreviewLinks(part.text) } }
    case 'tool': {
      const tool = view.tools[part.callId]
      return {
        type: 'tool-call',
        toolCallId: part.callId,
        toolName: tool?.name ?? 'tool',
        args: (tool?.args ?? {}) as Record<string, never>,
        ...(tool?.done ? { result: tool.result ?? (tool.ok ? 'ok' : null), isError: tool.ok === false } : {}),
      }
    }
    default:
      return { type: `data-${part.kind}`, data: part }
  }
}

/**
 * A live turn keeps one process group: thinking and tool calls in time order.
 * Text, step headings, questions and cards still break it and render normally.
 */
function toContent(parts: TurnPart[], view: TaskView, running: boolean): (Part | ProcessPart)[] {
  const out: (Part | ProcessPart)[] = []
  let run: TurnPart[] = []
  const at = (part: TurnPart): number => ('at' in part && part.at) || Date.now()
  const flush = (): void => {
    if (run.length === 0) return
    out.push({
      type: 'data-process',
      data: {
        parts: run,
        steps: run.filter((part) => part.kind === 'tool').length,
        durationMs: Math.max(0, Date.now() - at(run[0]!)),
        failed: 0,
        warn: false,
        live: running,
      },
    })
    run = []
  }
  parts.forEach((part, index) => {
    if (part.kind === 'tool' || part.kind === 'reasoning') {
      run.push(part)
      return
    }
    if (part.kind === 'summary' && parts.slice(index + 1).some((next) => next.kind === 'text' && next.text.trim() !== '')) {
      run.push({ kind: 'notice', tone: 'muted', text: '完成' })
      return
    }
    flush()
    out.push(toPart(part, view))
  })
  flush()
  return out
}

/** Parts that still show once a turn is over; everything else is process. */
const RESULT_PARTS: Partial<Record<TurnPart['kind'], true>> = {
  deliverable: true,
  summary: true,
  ask: true,
  preview: true,
  error: true,
  notice: true,
}

/**
 * A turn that merely hit a failed step and moved on is still a success; only a
 * turn that ended there (or a failed/stopped task) deserves the warning colour.
 */
function endsOnFailure(parts: TurnPart[], view: TaskView, isLast: boolean): boolean {
  if (isLast) return ['failed', 'cancelled', 'interrupted'].includes(view.status ?? '')
  const last = parts.findLast((part) => !(part.kind === 'text' && part.text.trim() === ''))
  return last?.kind === 'error' || (last?.kind === 'notice' && last.tone === 'warn')
}

/**
 * A finished turn reads as one result: the final answer and its cards stay,
 * every earlier explanation, step and tool call folds into one process block
 * above them. The last non-empty text is the answer; earlier text is process.
 */
function finishedContent(parts: TurnPart[], view: TaskView, durationMs: number, warn: boolean): (Part | ProcessPart)[] {
  let answerAt = parts.findLastIndex((part) => part.kind === 'text' && part.text.trim() !== '')
  const summaryAt = parts.findLastIndex((part) => part.kind === 'summary')
  const lastText = parts[answerAt]
  // Models sometimes append a one-line "done, waiting" after task.finish; the
  // answer they wrote before it is the one the user needs to read.
  if (summaryAt >= 0 && answerAt > summaryAt && lastText?.kind === 'text' && lastText.text.trim().length < 24) {
    for (let index = summaryAt - 1; index >= 0; index--) {
      const part = parts[index]
      if (part?.kind !== 'text' || part.text.trim() === '') continue
      if (part.text.trim().length >= lastText.text.trim().length * 1.5) answerAt = index
      break
    }
  }
  const process: TurnPart[] = []
  const tail: TurnPart[] = []
  parts.forEach((part, index) => {
    if (part.kind === 'text' && part.text.trim() === '') return
    // A final answer already says what happened; keep only a status row.
    if (part.kind === 'summary' && answerAt >= 0) {
      process.push({ kind: 'notice', tone: 'muted', text: '完成' })
      return
    }
    if (index === answerAt || RESULT_PARTS[part.kind]) tail.push(part)
    else process.push(part)
  })
  const tools = process.filter((part) => part.kind === 'tool')
  const failed = tools.filter((part) => view.tools[part.callId]?.ok === false).length
  if (warn) {
    for (const part of process) {
      if (part.kind === 'notice') {
        part.text = '失败'
        part.tone = 'warn'
      }
    }
  }
  const out: (Part | ProcessPart)[] = []
  if (process.length > 0 && tools.length === 0 && process.every((part) => part.kind === 'reasoning')) {
    for (const part of process) out.push(toPart(part, view))
  } else if (process.length > 0) {
    out.push({ type: 'data-process', data: { parts: process, steps: tools.length, durationMs, failed, warn } })
  }
  for (const part of tail) out.push(toPart(part, view))
  return out
}

const DONE_START = /^(已|都|全部|已经|改好|修好|完成|交付|做好|搞定)/
/** A closing paragraph that names any of these carries more than a restatement. */
const FRESH_TAIL = /假设|请确认|注意|确认一下|待确认/
const NUMBER = /\d+(?:[.,]\d+)?/g

function bigrams(text: string): Set<string> {
  const clean = text.replace(/[\s，。；：、,.;:!?！？"'“”‘’`*_()（）\-—…]/g, '')
  const out = new Set<string>()
  for (let index = 0; index < clean.length - 1; index += 1) out.add(clean.slice(index, index + 2))
  return out
}

/**
 * Models sometimes restate the whole result as a closing paragraph. When the
 * last paragraph reads like a wrap-up and most of it already appeared above,
 * keep the earlier copy only; a number or caveat only it mentions stays.
 */
export function dropRestatedTail(text: string): string {
  const parts = text.split(/\n{2,}/)
  const tail = parts.at(-1)?.trim() ?? ''
  if (parts.length < 2 || !DONE_START.test(tail) || FRESH_TAIL.test(tail)) return text
  const before = parts.slice(0, -1).join('\n')
  const seenNumbers = new Set(before.match(NUMBER) ?? [])
  if ((tail.match(NUMBER) ?? []).some((number) => !seenNumbers.has(number))) return text
  const keys = bigrams(tail)
  if (keys.size < 12) return text
  const earlier = bigrams(before)
  let hits = 0
  for (const key of keys) if (earlier.has(key)) hits += 1
  return hits / keys.size >= 0.7 ? parts.slice(0, -1).join('\n\n').trimEnd() : text
}

/** Share of `text`'s character pairs that also appear in `summary`. */
function coveredBy(text: string, summary: string): number {
  const keys = bigrams(text)
  if (keys.size === 0) return 0
  const other = bigrams(summary)
  let hits = 0
  for (const key of keys) if (other.has(key)) hits += 1
  return hits / keys.size
}

/**
 * A paragraph the summary already says is not repeated in the reply body.
 * Judge the paragraph's own content: a detailed body that merely mentions the
 * summary still has most of its own pairs outside it and stays.
 */
function unsummarized(text: string, summaries: string[]): string {
  if (summaries.length === 0) return text
  return text
    .split(/\n{2,}/)
    .filter((paragraph) => {
      const trimmed = paragraph.trim()
      return trimmed !== '' && !(trimmed.length >= 20 && summaries.some((summary) => coveredBy(trimmed, summary) >= 0.7))
    })
    .join('\n\n')
}

/**
 * Models often append their own "来源：[1] …" paragraph or a bare `[n] url`
 * list even though the answer part renders one. Drop that trailing block when
 * it is a numbered list.
 */
export function stripSourceTail(text: string): string {
  const at = text.search(/\n\s*(?:参考)?来源[:：]/)
  if (at >= 0) {
    const tail = text.slice(at)
    const cited = (tail.match(/\[\d{1,2}\]/g) ?? []).length
    // A short "来源：上面都出自…" closing sentence is worth keeping.
    if (cited >= 3 || /https?:\/\//.test(tail)) return text.slice(0, at).trimEnd()
  }
  const lines = text.split('\n')
  let cut = lines.length
  while (cut > 0 && /^\s*\[\d{1,2}\]\s*\S+/.test(lines[cut - 1] ?? '')) cut -= 1
  const removed = lines.slice(cut)
  if (removed.length > 1 || (removed.length === 1 && /https?:\/\//.test(removed[0] ?? ''))) {
    return lines.slice(0, cut).join('\n').trimEnd()
  }
  return text
}

function host(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/**
 * Numbered sources behind an answer's `[n]` markers: the search results and
 * fetched pages of this turn, in call order. No markers, no list.
 */
function citedSources(parts: TurnPart[], view: TaskView, answer: string): AnswerSource[] | null {
  let max = 0
  for (const match of answer.matchAll(/\[(\d{1,2})\]/g)) max = Math.max(max, Number(match[1]))
  if (max === 0) return null
  const sources: AnswerSource[] = []
  const seen = new Set<string>()
  const add = (url: unknown, title: unknown): void => {
    const link = typeof url === 'string' ? url : ''
    if (!link.startsWith('http') || seen.has(link)) return
    seen.add(link)
    sources.push({ title: typeof title === 'string' && title.trim() ? title.trim() : host(link), url: link })
  }
  for (const part of parts) {
    if (part.kind !== 'tool') continue
    const tool = view.tools[part.callId]
    if (!tool || tool.ok !== true) continue
    if (tool.name === 'web.search') {
      const results = (tool.result as { results?: { title?: unknown; url?: unknown }[] } | undefined)?.results ?? []
      for (const hit of results) add(hit.url, hit.title)
    } else if (tool.name === 'web.fetch') {
      add(tool.args.url, undefined)
    }
  }
  return sources.length === 0 ? null : sources.slice(0, Math.max(max, 1))
}

/** Insert the source list under the answer text, keeping cards after it. */
function withSources(content: (Part | ProcessPart)[], sources: AnswerSource[] | null): (Part | ProcessPart | SourcesPart)[] {
  if (!sources) return content
  const part: SourcesPart = { type: 'data-sources', data: { sources } }
  const at = content.findLastIndex((item) => item.type === 'text')
  if (at < 0) return [...content, part]
  return [...content.slice(0, at + 1), part, ...content.slice(at + 1)]
}

/** One preview card per site: the latest link replaces earlier expired ones. */
export function dedupePreviews(parts: TurnPart[]): TurnPart[] {
  const last = new Map<string, number>()
  parts.forEach((part, index) => {
    if (part.kind === 'preview') last.set(part.path || part.url, index)
  })
  return parts.filter((part, index) => part.kind !== 'preview' || last.get(part.path || part.url) === index)
}

/** Turns become one user + one assistant message each (Manus-style blocks). */
export function toThreadMessages(view: TaskView, running: boolean, showDetails = false, turnDurations: readonly number[] = []): ThreadMessageLike[] {
  const out: ThreadMessageLike[] = []
  view.turns.forEach((turn, index) => {
    const isLast = index === view.turns.length - 1
    if (turn.user) {
      out.push({
        id: `u-${turn.id}`,
        role: 'user',
        content: [{ type: 'text', text: turn.user.text || ' ' }],
        createdAt: new Date(turn.user.ts),
        metadata: { custom: { attachments: turn.user.attachments, picks: turn.user.picks ?? [] } },
      })
    }
    // task.finish's summary is often streamed again as plain text, before or
    // after the reply; show it once, in the summary card.
    const summaries = turn.parts.flatMap((p) => (p.kind === 'summary' && p.text.trim() ? [p.text.trim()] : []))
    const stripped = summaries.length
      ? turn.parts.flatMap((p): TurnPart[] => {
          if (p.kind !== 'text') return [p]
          let text = p.text.trim()
          for (const summary of summaries) {
            let changed = true
            while (changed) {
              changed = false
              if (text.startsWith(summary)) {
                text = text.slice(summary.length).trimStart()
                changed = true
              } else if (text.endsWith(summary)) {
                text = text.slice(0, -summary.length).trimEnd()
                changed = true
              }
            }
          }
          text = stripSourceTail(unsummarized(text.trim(), summaries))
          text = dropRestatedTail(text)
          return text ? [{ ...p, text }] : []
        })
      : turn.parts
    const parts = dedupePreviews(stripped)
      .map((p): TurnPart => (p.kind === 'text' && summaries.length === 0 ? { ...p, text: stripSourceTail(dropRestatedTail(p.text)) } : p))
      .filter((p) => !(p.kind === 'text' && p.text.trim() === ''))
    let base: (Part | ProcessPart)[]
    if (isLast && running) {
      base = toContent(parts, view, true)
    } else if (showDetails) {
      base = parts.filter((part) => !(part.kind === 'text' && part.text.trim() === '')).map((part) => toPart(part, view))
    } else {
      const started = Date.parse(turn.ts)
      const ended = Date.parse(view.turns[index + 1]?.ts ?? view.lastTs ?? turn.ts)
      const durationMs = Number.isFinite(started) && Number.isFinite(ended) ? Math.max(0, ended - started) : 0
      base = finishedContent(parts, view, turnDurations[index] ?? durationMs, endsOnFailure(parts, view, isLast))
    }
    const answer = stripped.flatMap((part) => (part.kind === 'text' ? [part.text] : [])).join('\n')
    const content = withSources(base, citedSources(parts, view, answer))
    if (content.length > 0 || (isLast && running)) {
      out.push({
        id: `a-${turn.id}`,
        role: 'assistant',
        content,
        createdAt: new Date(turn.ts),
        status: isLast && running ? { type: 'running' } : { type: 'complete', reason: 'stop' },
        // A message sent mid-run opens a fresh turn while the previous step's tool
        // is still going; the Agent only reads it once that tool returns.
        metadata: {
          custom: {
            busy: isLast && running && parts.length === 0 && Object.values(view.tools).some((tool) => !tool.done),
            roundId: turn.user?.roundId,
            sentToMain: turn.user?.roundId !== undefined && view.sentRounds[turn.user.roundId] === true,
          },
        },
      })
    }
  })
  return out
}
