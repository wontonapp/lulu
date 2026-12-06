/**
 * Folds the task event log (docs/api.md, "事件与 SSE") into everything the
 * workspace renders: thread turns, plan, tool calls, terminal, browser frame,
 * files, deliverables. Pure, so the timeline can replay any prefix of the log.
 * Unknown kinds and extra payload fields are ignored on purpose (forward compat).
 */
import type { PlanStep, TaskStatus } from '@cellar/shared'

import { splitPicks, type PreviewPick } from './pick'
import type { Deliverable } from './types'

export interface WireEvent {
  seq: number
  ts: string
  kind: string
  payload: Record<string, unknown>
}

export interface ToolView {
  callId: string
  name: string
  args: Record<string, unknown>
  seq: number
  ts: string
  stepId: string | null
  done: boolean
  ok?: boolean
  result?: unknown
  error?: string
  category?: string
  doneTs?: string
  output: string
  /** `local` means the API ran it on the host itself (sandboxd was unreachable). */
  executor?: string
}

export type TurnPart =
  | { kind: 'text'; messageId: string; text: string; at?: number; seq?: number }
  | { kind: 'reasoning'; messageId: string; text: string; at?: number; seq?: number; done: boolean; durationMs?: number }
  | { kind: 'tool'; callId: string }
  | { kind: 'step'; stepId: string; title: string }
  | { kind: 'plan' }
  | { kind: 'ask'; questionId: string; question: string; options?: string[] }
  | { kind: 'deliverable'; deliverable: Deliverable }
  | { kind: 'preview'; url: string; path: string; expiresAt: number; pageId?: string }
  | { kind: 'error'; message: string; category: string | undefined }
  | { kind: 'sandbox'; tier: string; sandboxId: string; createMs: number }
  | { kind: 'summary'; text: string }
  | { kind: 'notice'; tone: 'muted' | 'warn'; text: string }

export interface Turn {
  id: string
  ts: string
  /** `roundId` is the round this sentence opened; replies are sent to main by it. */
  user: { messageId: string; roundId?: string; text: string; attachments: string[]; picks?: PreviewPick[]; ts: string; seq: number } | null
  parts: TurnPart[]
}

export interface TermLine {
  seq: number
  callId: string
  stream: 'cmd' | 'stdout' | 'stderr' | 'exit'
  text: string
}

export interface Marker {
  seq: number
  ts: string
  kind: 'user' | 'step' | 'tool' | 'ask' | 'deliverable' | 'error' | 'done' | 'takeover'
  label: string
}

export interface SandboxView {
  tier: string
  sandboxId: string | null
  state: 'claiming' | 'ready' | 'released'
  purpose?: string
  createMs?: number
  reason?: string
}

export interface TaskView {
  taskId: string | null
  prompt: string
  status: TaskStatus | null
  queuePosition: number | null
  statusDetail: string | null
  turns: Turn[]
  plan: PlanStep[]
  planSeen: boolean
  tools: Record<string, ToolView>
  terminal: TermLine[]
  frame: { data: string; mime: string; url: string | null; seq: number } | null
  takeover: { active: boolean; by: string | null; since: string | null }
  fileLog: { seq: number; path: string; action: string }[]
  deliverables: Deliverable[]
  preview: { url: string; path: string; expiresAt: number; pageId?: string } | null
  ask: { questionId: string; question: string; seq: number; answered: boolean; options?: string[] } | null
  sandboxes: Record<string, SandboxView>
  failure: { message: string; category: string | undefined } | null
  usage: { inputTokens: number; outputTokens: number } | null
  currentStepId: string | null
  lastSeq: number
  firstTs: string | null
  lastTs: string | null
  markers: Marker[]
  /** Rounds whose reply the user already sent to the main chat, by round id. */
  sentRounds: Record<string, true>
  /** The newest message an Agent picked up, until it starts answering. */
  seen: { messageId: string; agentId: string; at: string } | null
  /** People typing in this chat right now, by user id. */
  typing: Record<string, true>
}

export const EMPTY_VIEW: TaskView = {
  taskId: null,
  prompt: '',
  sentRounds: {},
  status: null,
  queuePosition: null,
  statusDetail: null,
  turns: [],
  plan: [],
  planSeen: false,
  tools: {},
  terminal: [],
  frame: null,
  takeover: { active: false, by: null, since: null },
  fileLog: [],
  deliverables: [],
  preview: null,
  ask: null,
  sandboxes: {},
  failure: null,
  usage: null,
  currentStepId: null,
  lastSeq: 0,
  firstTs: null,
  lastTs: null,
  markers: [],
  seen: null,
  typing: {},
}

/** Tools whose card already exists elsewhere (plan card, ask card, summary). */
export const SILENT_TOOLS = new Set(['plan.update', 'ask.user', 'task.finish'])

const OUTPUT_CAP = 64 * 1024
const TERMINAL_CAP = 4000

const str = (value: unknown): string => (typeof value === 'string' ? value : '')
const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

const STRAGGLER_MS = 40

function lastTurn(view: TaskView): { turns: Turn[]; turn: Turn } {
  const turns = view.turns.slice()
  const existing = turns[turns.length - 1]
  if (existing) {
    const turn = { ...existing, parts: existing.parts.slice() }
    turns[turns.length - 1] = turn
    return { turns, turn }
  }
  const turn: Turn = { id: 'turn-0', ts: view.lastTs ?? new Date().toISOString(), user: null, parts: [] }
  turns.push(turn)
  return { turns, turn }
}

function pushPart(view: TaskView, part: TurnPart): TaskView {
  const { turns, turn } = lastTurn(view)
  turn.parts.push(part)
  return { ...view, turns }
}

function mark(view: TaskView, event: WireEvent, kind: Marker['kind'], label: string): TaskView {
  return { ...view, markers: [...view.markers, { seq: event.seq, ts: event.ts, kind, label }] }
}

function capTerminal(lines: TermLine[]): TermLine[] {
  return lines.length > TERMINAL_CAP ? lines.slice(lines.length - TERMINAL_CAP) : lines
}

function commandLine(name: string, args: Record<string, unknown>): string | null {
  if (name === 'shell.run') return `$ ${str(args.command)}`
  if (name === 'python.run') {
    const first = str(args.code).split('\n').find((line) => line.trim()) ?? ''
    return `$ python3  # ${first.slice(0, 120)}`
  }
  return null
}

function addUserTurn(view: TaskView, event: WireEvent, messageId: string, roundId: string, raw: string, attachments: string[]): TaskView {
  const parsed = splitPicks(raw)
  const text = parsed.text
  const turns = view.turns.slice()
  const last = turns[turns.length - 1]
  // The prompt arrives as task.created and again as message.user; keep one.
  if (last && last.user && last.parts.length === 0 && last.user.text === text) {
    turns[turns.length - 1] = { ...last, user: { ...last.user, messageId, roundId, attachments, picks: parsed.picks, seq: event.seq } }
    return { ...view, turns }
  }
  turns.push({ id: `turn-${event.seq}`, ts: event.ts, user: { messageId, roundId, text, attachments, picks: parsed.picks, ts: event.ts, seq: event.seq }, parts: [] })
  return { ...view, turns }
}

function updateStep(plan: PlanStep[], stepId: string, patch: Partial<PlanStep>): PlanStep[] {
  return plan.map((step) => (step.id === stepId ? { ...step, ...patch } : step))
}

export function applyEvent(input: TaskView, event: WireEvent): TaskView {
  if (event.seq <= input.lastSeq && input.lastSeq > 0) return input
  let view: TaskView = {
    ...input,
    lastSeq: Math.max(input.lastSeq, event.seq),
    firstTs: input.firstTs ?? event.ts,
    lastTs: event.ts,
  }
  const p = record(event.payload)

  switch (event.kind) {
    case 'task.created': {
      view = { ...view, taskId: str(p.taskId) || view.taskId, prompt: str(p.prompt) }
      view = addUserTurn(view, event, 'prompt', str(p.roundId), str(p.prompt), [])
      return mark(view, event, 'user', splitPicks(str(p.prompt)).text)
    }
    case 'message.user': {
      const attachments = Array.isArray(p.attachments) ? p.attachments.filter((a): a is string => typeof a === 'string') : []
      view = addUserTurn(view, event, str(p.messageId), str(p.roundId) || str(p.messageId), str(p.text), attachments)
      if (view.ask && !view.ask.answered) view = { ...view, ask: { ...view.ask, answered: true } }
      return mark(view, event, 'user', splitPicks(str(p.text)).text)
    }
    case 'message.assistant': {
      if (view.turns.length === 0) return pushPart(view, { kind: 'text', messageId: str(p.messageId), text: '', seq: event.seq })
      return { ...view, seen: null }
    }
    case 'message.seen':
      return { ...view, seen: { messageId: str(p.messageId), agentId: str(p.agentId), at: event.ts } }
    case 'chat.typing': {
      const userId = str(p.userId)
      const typing = { ...view.typing }
      if (p.hasText === true) typing[userId] = true
      else delete typing[userId]
      return { ...view, typing }
    }
    case 'message.to_main':
      return p.roundId ? { ...view, sentRounds: { ...view.sentRounds, [str(p.roundId)]: true } } : view
    case 'task.token': {
      const messageId = str(p.messageId)
      const text = str(p.text)
      const at = Date.parse(event.ts)
      const { turns, turn } = lastTurn(view)
      const index = turn.parts.findLastIndex((part) => part.kind === 'text' && part.messageId === messageId)
      const last = index >= 0 ? turn.parts[index] : undefined
      // The API forwards a model step's text and its tool calls separately, so the
      // rest of a sentence can land a millisecond after the call it precedes. A
      // real next step starts hundreds of ms later (measured ≥240 ms); anything
      // closer still belongs to the sentence, not after the card.
      const straggler = last?.kind === 'text' && last.at !== undefined && at - last.at < STRAGGLER_MS
      if (last?.kind === 'text' && (index === turn.parts.length - 1 || straggler)) {
        turn.parts[index] = { ...last, text: last.text + text, at }
      } else {
        turn.parts.push({ kind: 'text', messageId, text, at, seq: event.seq })
      }
      return { ...view, turns, seen: null }
    }
    case 'task.reasoning': {
      const messageId = str(p.messageId)
      const at = Date.parse(event.ts)
      const { turns, turn } = lastTurn(view)
      const index = turn.parts.findLastIndex((part) => part.kind === 'reasoning' && part.messageId === messageId && !part.done)
      const last = index >= 0 ? turn.parts[index] : undefined
      if (last?.kind === 'reasoning') turn.parts[index] = { ...last, text: last.text + str(p.text), at }
      else turn.parts.push({ kind: 'reasoning', messageId, text: str(p.text), at, seq: event.seq, done: false })
      return { ...view, turns }
    }
    case 'task.reasoning_end': {
      const messageId = str(p.messageId)
      const doneAt = Date.parse(event.ts)
      const { turns, turn } = lastTurn(view)
      const index = turn.parts.findLastIndex((part) => part.kind === 'reasoning' && part.messageId === messageId && !part.done)
      const last = index >= 0 ? turn.parts[index] : undefined
      if (last?.kind === 'reasoning') {
        const durationMs = Number.isFinite(doneAt) && last.at !== undefined ? Math.max(0, doneAt - last.at) : num(p.durationMs)
        turn.parts[index] = { ...last, done: true, durationMs }
      }
      return { ...view, turns }
    }
    case 'tool.call': {
      const callId = str(p.callId)
      const name = str(p.name)
      const args = record(p.args)
      const tool: ToolView = { callId, name, args, seq: event.seq, ts: event.ts, stepId: view.currentStepId, done: false, output: '' }
      view = { ...view, tools: { ...view.tools, [callId]: tool } }
      const cmd = commandLine(name, args)
      if (cmd) view = { ...view, terminal: capTerminal([...view.terminal, { seq: event.seq, callId, stream: 'cmd', text: cmd }]) }
      if (name === 'task.finish') return pushPart(view, { kind: 'summary', text: str(args.summary) })
      if (SILENT_TOOLS.has(name)) return view
      view = pushPart(view, { kind: 'tool', callId })
      return mark(view, event, 'tool', name)
    }
    case 'tool.result': {
      const callId = str(p.callId)
      const tool = view.tools[callId]
      if (!tool) return view
      const ok = p.ok === true
      const executor = p.result && typeof p.result === 'object' ? (p.result as { executor?: unknown }).executor : undefined
      const next: ToolView = {
        ...tool,
        done: true,
        ok,
        result: p.result,
        doneTs: event.ts,
        ...(typeof executor === 'string' ? { executor } : {}),
        ...(typeof p.error === 'string' ? { error: p.error } : {}),
        ...(typeof p.category === 'string' ? { category: p.category } : {}),
      }
      view = { ...view, tools: { ...view.tools, [callId]: next } }
      if (commandLine(tool.name, tool.args) && !ok) {
        const text = `✗ ${next.error ?? '失败'}`
        view = { ...view, terminal: capTerminal([...view.terminal, { seq: event.seq, callId, stream: 'exit', text }]) }
      }
      return view
    }
    case 'terminal.output': {
      const callId = str(p.callId)
      const chunk = str(p.chunk)
      const stream = p.stream === 'stderr' ? 'stderr' : 'stdout'
      view = { ...view, terminal: capTerminal([...view.terminal, { seq: event.seq, callId, stream, text: chunk }]) }
      const tool = view.tools[callId]
      if (tool && tool.output.length < OUTPUT_CAP) {
        view = { ...view, tools: { ...view.tools, [callId]: { ...tool, output: (tool.output + chunk).slice(0, OUTPUT_CAP) } } }
      }
      return view
    }
    case 'plan.updated': {
      const steps = Array.isArray(p.steps) ? (p.steps as PlanStep[]) : []
      // Steps that just finished become timeline stops (the API may not send step.started).
      const before = new Map(view.plan.map((s) => [s.id, s.status]))
      const finished = steps.filter((s) => s.status === 'done' && before.has(s.id) && before.get(s.id) !== 'done')
      view = { ...view, plan: steps }
      for (const step of finished) view = mark(view, event, 'step', step.title)
      if (!view.planSeen) view = pushPart({ ...view, planSeen: true }, { kind: 'plan' })
      return view
    }
    case 'step.started': {
      const stepId = str(p.stepId)
      const title = str(p.title)
      view = { ...view, currentStepId: stepId, plan: updateStep(view.plan, stepId, { status: 'running' }) }
      view = pushPart(view, { kind: 'step', stepId, title })
      return mark(view, event, 'step', title)
    }
    case 'step.finished': {
      const stepId = str(p.stepId)
      const status = p.status === 'skipped' ? 'skipped' : 'done'
      const patch: Partial<PlanStep> = { status, ...(typeof p.summary === 'string' ? { detail: p.summary } : {}) }
      return { ...view, plan: updateStep(view.plan, stepId, patch) }
    }
    case 'ask.user': {
      const options = Array.isArray(p.options) ? p.options.filter((option): option is string => typeof option === 'string') : []
      const ask = { questionId: str(p.questionId), question: str(p.question), seq: event.seq, answered: false, ...(options.length ? { options } : {}) }
      view = pushPart({ ...view, ask }, { kind: 'ask', questionId: ask.questionId, question: ask.question, ...(options.length ? { options } : {}) })
      return mark(view, event, 'ask', ask.question)
    }
    case 'deliverable.created': {
      const deliverable: Deliverable = {
        id: str(p.deliverableId),
        name: str(p.name),
        path: str(p.path),
        size: num(p.size),
        mime: str(p.mime),
        createdAt: event.ts,
      }
      view = { ...view, deliverables: [...view.deliverables, deliverable] }
      view = pushPart(view, { kind: 'deliverable', deliverable })
      return mark(view, event, 'deliverable', deliverable.name)
    }
    case 'preview.ready': {
      const preview = { url: str(p.url), path: str(p.path), expiresAt: num(p.expiresAt), pageId: typeof p.pageId === 'string' ? p.pageId : undefined }
      return pushPart({ ...view, preview }, { kind: 'preview', ...preview })
    }
    case 'browser.frame':
      return { ...view, frame: { data: str(p.data), mime: str(p.mime) || 'image/jpeg', url: str(p.url) || null, seq: event.seq } }
    case 'browser.takeover': {
      if (p.state === 'start') {
        const by = str(p.by) || null
        view = { ...view, takeover: { active: true, by, since: event.ts } }
        return mark(view, event, 'takeover', `${by ?? '有人'}接管了浏览器`)
      }
      const minutes = Math.max(1, Math.round(num(p.durationMs) / 60_000))
      const by = str(p.by) || null
      view = { ...view, takeover: { active: false, by, since: null } }
      return mark(view, event, 'takeover', `${by ?? '有人'}接管了 ${minutes} 分钟，已交还`)
    }
    case 'file.changed':
      return { ...view, fileLog: [...view.fileLog, { seq: event.seq, path: str(p.path), action: str(p.action) }] }
    case 'sandbox.claim': {
      const tier = str(p.tier)
      return { ...view, sandboxes: { ...view.sandboxes, [tier]: { tier, sandboxId: null, state: 'claiming', purpose: str(p.purpose) } } }
    }
    case 'sandbox.ready': {
      const tier = str(p.tier)
      const sandboxId = str(p.sandboxId)
      const createMs = num(p.createMs)
      const prev = view.sandboxes[tier]
      view = { ...view, sandboxes: { ...view.sandboxes, [tier]: { ...prev, tier, sandboxId, state: 'ready', createMs } } }
      return pushPart(view, { kind: 'sandbox', tier, sandboxId, createMs })
    }
    case 'sandbox.release': {
      const tier = str(p.tier)
      const prev = view.sandboxes[tier]
      return {
        ...view,
        sandboxes: { ...view.sandboxes, [tier]: { ...prev, tier, sandboxId: str(p.sandboxId), state: 'released', reason: str(p.reason) } },
      }
    }
    case 'task.notice':
      return pushPart(view, { kind: 'notice', tone: 'muted', text: str(p.text) })

    case 'task.status': {
      const status = str(p.status) as TaskStatus
      view = {
        ...view,
        status,
        queuePosition: typeof p.queuePosition === 'number' ? p.queuePosition : null,
        statusDetail: typeof p.detail === 'string' ? p.detail : null,
      }
      if (status === 'cancelled') view = pushPart(view, { kind: 'notice', tone: 'muted', text: '任务已停止' })
      if (status === 'interrupted') view = pushPart(view, { kind: 'notice', tone: 'warn', text: '这一步卡住了，任务在这里停下' })
      return view
    }
    case 'task.finished': {
      const usage = record(p.usage)
      view = { ...view, usage: { inputTokens: num(usage.inputTokens), outputTokens: num(usage.outputTokens) } }
      if (!view.status || view.status === 'running') view = { ...view, status: 'done' }
      return mark(view, event, 'done', '完成')
    }
    case 'task.failed': {
      const failure = { message: str(p.message), category: str(p.category) || undefined }
      view = pushPart({ ...view, failure, status: 'failed' }, { kind: 'error', ...failure })
      return mark(view, event, 'error', failure.message)
    }
    case 'log': {
      if (p.level !== 'error') return view
      return pushPart(view, { kind: 'error', message: str(p.message), category: str(p.category) || undefined })
    }
    default:
      return view
  }
}

export function foldEvents(events: readonly WireEvent[], until?: number | null): TaskView {
  let view = EMPTY_VIEW
  for (const event of events) {
    if (until !== null && until !== undefined && event.seq > until) break
    view = applyEvent(view, event)
  }
  return view
}

/** Accepts a decoded wire event; returns null for anything that is not one. */
export function toWireEvent(value: unknown): WireEvent | null {
  const v = record(value)
  if (typeof v.seq !== 'number' || typeof v.kind !== 'string') return null
  return { seq: v.seq, ts: str(v.ts) || new Date().toISOString(), kind: v.kind, payload: record(v.payload) }
}
