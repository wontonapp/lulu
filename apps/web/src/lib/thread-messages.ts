import { humanizePreviewLinks, type MessageReactionView } from '@cellar/shared'
import type { ThreadMessageLike } from '@assistant-ui/react'

import type { DeliveryView, TaskView, TurnPart } from './task-view'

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
    case 'deliverable':
      if (part.deliverable.mime.startsWith('image/')) return { type: 'data-image', data: { imageId: part.deliverable.id, prompt: '', count: 1, status: 'running', done: 1, images: [part.deliverable] } }
      return { type: 'data-deliverable', data: part }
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

/** Parts that still show once a turn is over; everything else is process. */
const RESULT_PARTS: Partial<Record<TurnPart['kind'], true>> = {
  deliverable: true,
  image: true,
  summary: true,
  ask: true,
  preview: true,
  error: true,
  notice: true,
}

/** Parts that represent work beyond plain text or reasoning-only streaming. */
const WORK_PARTS: Partial<Record<TurnPart['kind'], true>> = {
  tool: true,
  plan: true,
  step: true,
  sandbox: true,
}

/**
 * A live turn keeps one main process block: thinking, plan, steps, tool calls
 * and intermediate prose stay inside in time order; only already-produced
 * result cards render below it. Pure-text streaming with no work stays plain.
 */
function liveContent(parts: TurnPart[], view: TaskView, turnId: string): (Part | ProcessPart)[] {
  if (!parts.some((part) => WORK_PARTS[part.kind])) {
    return parts.map((part) => toPart(part, view))
  }
  const hasText = parts.some((part) => part.kind === 'text' && part.text.trim() !== '')
  const process: TurnPart[] = []
  const tail: TurnPart[] = []
  for (const part of parts) {
    if (part.kind === 'text' && part.text.trim() === '') continue
    if (part.kind === 'summary' && hasText) {
      process.push({ kind: 'notice', tone: 'muted', text: '完成' })
      continue
    }
    if (RESULT_PARTS[part.kind]) tail.push(part)
    else process.push(part)
  }
  const out: (Part | ProcessPart)[] = []
  if (process.length > 0) {
    const tools = process.filter((part) => part.kind === 'tool')
    const failed = tools.filter((part) => view.tools[part.callId]?.ok === false).length
    out.push({
      type: 'data-process',
      data: {
        turnId,
        parts: process,
        steps: tools.length,
        failed,
        warn: false,
        live: true,
      },
    })
  }
  for (const part of tail) out.push(toPart(part, view))
  return out
}

/**
 * A turn that merely hit a failed step and moved on is still a success; only a
 * turn that ended there (or a failed/stopped task) deserves the warning colour.
 */
function endsOnFailure(parts: TurnPart[], view: TaskView, isLast: boolean): boolean {
  if (view.failure?.category === 'step_limit') return false
  if (isLast) return ['failed', 'cancelled', 'interrupted'].includes(view.status ?? '')
  const last = parts.findLast((part) => !(part.kind === 'text' && part.text.trim() === ''))
  return last?.kind === 'error' || (last?.kind === 'notice' && last.tone === 'warn')
}

/**
 * A finished turn reads as one result: the final answer and its cards stay,
 * every earlier explanation, step and tool call folds into one process block
 * above them. The last non-empty text is the answer; earlier text is process.
 */
function finishedContent(parts: TurnPart[], view: TaskView, warn: boolean, turnId: string): (Part | ProcessPart)[] {
  let answerAt = parts.findLastIndex((part) => part.kind === 'text' && part.text.trim() !== '')
  const summaryAt = parts.findLastIndex((part) => part.kind === 'summary')
  const lastText = parts[answerAt]
  // Models sometimes append a one-line "done, waiting" after task_finish; the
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
    out.push({ type: 'data-process', data: { turnId, parts: process, steps: tools.length, failed, warn } })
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

/**
 * Chat has no source list; a bare `[1]` there reads like a typo. Keep code
 * spans/fences untouched and keep index syntax after ASCII identifiers or
 * brackets (`arr[0]`, `[[1]]`); every other bare marker is dropped.
 */
export function stripCitations(text: string): string {
  let out = ''
  let index = 0
  while (index < text.length) {
    if (text.startsWith('```', index)) {
      const close = text.indexOf('\n```', index + 3)
      const lineEnd = close < 0 ? -1 : text.indexOf('\n', close + 1)
      const stop = close < 0 ? text.length : lineEnd < 0 ? text.length : lineEnd + 1
      out += text.slice(index, stop)
      index = stop
      continue
    }
    if (text[index] === '`') {
      let ticks = 0
      while (text[index + ticks] === '`') ticks += 1
      const fence = '`'.repeat(ticks)
      const close = text.indexOf(fence, index + ticks)
      const lineEnd = text.indexOf('\n', index + ticks)
      const stop = close >= 0 && (lineEnd < 0 || close < lineEnd) ? close + ticks : lineEnd < 0 ? text.length : lineEnd
      out += text.slice(index, stop)
      index = stop
      continue
    }
    if (text[index] === '[') {
      const marker = /^\[\d{1,2}\](?!\()/.exec(text.slice(index, index + 5))
      const previous = out.at(-1)
      if (marker && !(previous && /[A-Za-z0-9_\[\]]/.test(previous))) {
        if (out.endsWith(' ')) out = out.slice(0, -1)
        index += marker[0].length
        if (text[index] === ' ' && (out === '' || out.endsWith('\n'))) index += 1
        continue
      }
    }
    out += text[index]
    index += 1
  }
  return out.trimStart().trimEnd()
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
    if (tool.name === 'web_search') {
      const results = (tool.result as { results?: { title?: unknown; url?: unknown }[] } | undefined)?.results ?? []
      for (const hit of results) add(hit.url, hit.title)
    } else if (tool.name === 'web_fetch') {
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
export function toThreadMessages(view: TaskView, running: boolean, showDetails = false, seqOf: Map<string, number> = new Map()): ThreadMessageLike[] {
  const out: ThreadMessageLike[] = []
  view.turns.forEach((turn, index) => {
    const isLast = index === view.turns.length - 1
    if (turn.user) {
      out.push({
        id: `u-${turn.id}`,
        role: 'user',
        content: [{ type: 'text', text: turn.user.text || ' ' }],
        createdAt: new Date(turn.user.ts),
        metadata: {
          custom: {
            attachments: turn.user.attachments,
            picks: turn.user.picks ?? [],
            reactions: turn.user.reactions,
            messageIds: [turn.user.messageId],
            clientId: turn.user.clientId,
            read: turn.user.read === true,
            seq: seqOf.get(turn.user.messageId),
            originChannel: turn.user.originChannel,
          },
        },
      })
    }
    // task_finish's summary is often streamed again as plain text, before or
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
    const answer = parts.flatMap((part) => (part.kind === 'text' ? [part.text] : [])).join('\n')
    const sources = citedSources(parts, view, answer)
    const shown = sources ? parts : parts.map((part): TurnPart => (part.kind === 'text' ? { ...part, text: stripCitations(part.text) } : part))
    let base: (Part | ProcessPart)[]
    if (isLast && running) {
      base = liveContent(shown, view, turn.id)
    } else if (showDetails) {
      base = shown.filter((part) => !(part.kind === 'text' && part.text.trim() === '')).map((part) => toPart(part, view))
    } else {
      base = finishedContent(shown, view, endsOnFailure(shown, view, isLast), turn.id)
    }
    const content = isLast && running ? base : withSources(base, sources)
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
            // Text folded into the summary card or dropped as a restated tail is
            // still a message the reader can have unread; the row keeps its id.
            messageIds: turn.parts.flatMap((part) => ('messageId' in part && part.messageId ? [part.messageId] : [])),
            seq: Math.max(0, ...turn.parts.map((part) => ('messageId' in part && part.messageId ? seqOf.get(part.messageId) ?? 0 : 0)), seqOf.get(turn.user?.messageId ?? '') ?? 0),
            sentToMain: turn.user?.roundId !== undefined && view.sentRounds[turn.user.roundId] === true,
            delivery: ([...parts].reverse().find((part) => 'delivery' in part && part.delivery !== undefined) as { delivery?: DeliveryView } | undefined)?.delivery ?? turn.delivery,
            channel: ([...parts].reverse().find((part) => 'channel' in part && part.channel) as { channel?: string } | undefined)?.channel ?? turn.delivery?.channel,
          },
        },
      })
    }
  })
  return out
}

export interface StoredMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  channel?: string
  originChannel?: string | null
  delivery?: { status: 'queued' | 'sending' | 'sent' | 'failed'; sent: number; total: number; channel: string; category?: string }
  deliverable?: { id?: string; name: string; path?: string; size: number; mime: string }
  attachments: string[]
  reactions: MessageReactionView[]
  clientId?: string | null
  read?: boolean
  createdAt: string
  seq: number
  roundId?: string | null
}

/**
 * Older turns come from the message table; the live tail comes from events.
 * Skip rows the fold already has so a message arriving in both shows once.
 */
export function toStoredMessages(rows: readonly StoredMessage[], view: TaskView): ThreadMessageLike[] {
  const seen = new Set<string>()
  for (const turn of view.turns) {
    if (turn.user) seen.add(turn.user.messageId)
    for (const part of turn.parts) if ('messageId' in part) seen.add(part.messageId)
  }
  return rows
    .filter((row) => !view.removedBubbleIds[row.id] && !(row.deliverable?.id && view.removedBubbleIds[row.deliverable.id]))
    .filter((row) => !seen.has(row.id))
    .filter((row) => row.role !== 'assistant' || row.text.trim() !== '')
    .map((row) => ({
      id: row.id,
      role: row.role,
      content: row.deliverable && row.deliverable.mime.startsWith('image/')
        ? [{ type: 'data' as const, name: 'image', data: { imageId: row.id, prompt: '', count: 1, status: 'running', done: 1, images: [{ id: row.deliverable.id ?? row.id, ...row.deliverable, path: row.deliverable.path ?? '' }] } }]
        : row.deliverable
          ? [{ type: 'data' as const, name: 'deliverable', data: { deliverable: { id: row.deliverable.id ?? row.id, ...row.deliverable, path: row.deliverable.path ?? '' } } }]
          : [{ type: 'text' as const, text: row.text || ' ' }],
      createdAt: new Date(row.createdAt),
      ...(row.role === 'assistant' ? { status: { type: 'complete' as const, reason: 'stop' as const } } : {}),
      metadata: { custom: { attachments: row.attachments, picks: [], reactions: row.reactions, messageIds: [row.id], clientId: row.clientId ?? undefined, read: row.read === true, seq: row.seq, roundId: row.roundId, channel: row.channel, originChannel: row.originChannel, delivery: row.delivery } },
    }))
}
