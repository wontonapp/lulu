/**
 * Folds a conversation's task events into rounds and bubbles. The wire keeps
 * tool noise in one folded block per round; only text after the last tool call
 * becomes a message bubble (docs/api.md, "轮次和消息气泡").
 */
import { useMemo, useRef } from 'react'
import type { WireEvent } from '@/lib/task-view'
import type { Deliverable } from '@/lib/types'

import type { ActivityTarget, AgentClip, AgentState, Ask, Bubble, Round, RoundProcess, RoundStep, TaskCard, ToolCategory } from './model'

export interface AgentView {
  rounds: Round[]
  liveRoundId: string | null
  state: AgentState
  tool: ToolCategory | null
  target: ActivityTarget | null
  clip: AgentClip | null
  clipMode: 'loop' | 'once'
  ask: Ask | null
  status: string | null
}

export const EMPTY_AGENT_VIEW: AgentView = {
  rounds: [],
  liveRoundId: null,
  state: 'unknown',
  tool: null,
  target: null,
  clip: null,
  clipMode: 'loop',
  ask: null,
  status: null,
}

const STATES: Record<string, true> = {
  idle: true,
  listening: true,
  thinking: true,
  working: true,
  speaking: true,
  waiting: true,
  sleeping: true,
  unavailable: true,
  unknown: true,
}
const CLIP_NAMES: Record<string, true> = { idle: true, think: true, work: true, speak: true, listen: true, wait: true, sleep: true }
const AGENT_TOOLS: Record<string, true> = { search: true, browser: true, code: true, file: true, context: true }

function targetOf(value: unknown): ActivityTarget | null {
  if (!value || typeof value !== 'object') return null
  const row = value as { kind?: unknown; value?: unknown; name?: unknown }
  if (row.kind === 'domain' && typeof row.value === 'string') return { kind: 'domain', value: row.value }
  if (row.kind === 'file' && typeof row.name === 'string') return { kind: 'file', name: row.name }
  if (row.kind === 'connector' && typeof row.name === 'string') return { kind: 'connector', name: row.name }
  return null
}

const step = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback)

function categoryOf(name: string): ToolCategory {
  if (name === 'web.search' || name === 'web.fetch' || name.startsWith('browser.')) {
    return name === 'browser.open' ? 'browser' : 'search'
  }
  if (name === 'shell.run' || name === 'python.run' || name === 'file.write' || name === 'file.edit') return 'code'
  if (name.startsWith('file.') || name === 'deliver') return 'file'
  return 'file'
}

function objectOf(args: Record<string, unknown>): string {
  const url = args.url ?? args.href
  if (typeof url === 'string') {
    try {
      return new URL(url).hostname
    } catch {
      // A bare host still reads better than nothing.
      return url.slice(0, 60)
    }
  }
  const file = args.path ?? args.file
  if (typeof file === 'string') return file.split('/').pop()?.slice(0, 60) ?? ''
  const connector = args.connector ?? args.server
  if (typeof connector === 'string') return connector.slice(0, 60)
  return ''
}

function stepTextWith(name: string, args: Record<string, unknown>): string {
  const object = objectOf(args)
  if (!object) return STEP_TEXT[name] ?? '处理了一步'
  if (name === 'web.fetch' || name === 'browser.open') return `在开 ${object}`
  if (name === 'web.search') return `在查 ${object}`
  if (name === 'file.read') return `在看 ${object}`
  if (name === 'file.write' || name === 'file.edit') return `在写 ${object}`
  if (name === 'deliver') return `在交 ${object}`
  return STEP_TEXT[name] ?? '处理了一步'
}

const STEP_TEXT: Record<string, string> = {
  'web.search': '查了网页',
  'web.fetch': '看了网页',
  'browser.open': '打开了网页',
  'browser.screenshot': '截了图',
  'file.list': '找了文件',
  'file.read': '看了文件',
  'file.write': '写了文件',
  'file.edit': '改了文件',
  'shell.run': '跑了命令',
  'python.run': '算了数据',
  deliver: '交了文件',
  'preview.publish': '做了网页',
  'plan.update': '列了计划',
  'env.request_resources': '申请了资源',
  remember: '记了下来',
}

interface Draft {
  round: Round
  process: RoundProcess
  /** Text after the last tool call becomes a bubble; earlier text is process. */
  pendingText: string
}

function newDraft(id: string): Draft {
  return {
    round: { id, user: null, process: null, status: 'running', bubbles: [], tasks: [] },
    process: { steps: [], tools: [], durationMs: 0, failed: false, running: true },
    pendingText: '',
  }
}

function pageOf(payload: Record<string, unknown>) {
  const id = step(payload.pageId ?? payload.id)
  if (!id) return null
  return { id, title: step(payload.title ?? payload.name ?? payload.text, '网页'), version: typeof (payload.pageVersion ?? payload.version) === 'number' ? Number(payload.pageVersion ?? payload.version) : 1, kind: 'page' as const }
}

function bubbleOf(payload: Record<string, unknown>): Bubble | null {
  const kind = step(payload.type ?? payload.kind)
  if (kind === 'text') {
    const value = step(payload.text)
    return value ? { kind: 'text', text: value, ...(step(payload.messageId) ? { id: step(payload.messageId) } : {}) } : null
  }
  if (kind === 'page') {
    const page = pageOf(payload)
    return page ? { kind: 'page', page } : null
  }
  if (kind === 'deliverable') {
    const deliverable: Deliverable = {
      id: step(payload.deliverableId) || undefined,
      name: step(payload.text ?? payload.name, '文件'),
      path: '',
      size: typeof payload.deliverableSize === 'number' ? payload.deliverableSize : 0,
      mime: step(payload.deliverableMime),
    }
    const page = pageOf(payload)
    return { kind: 'deliverable', deliverable, ...(page ? { page: { ...page, kind: 'deliverable' as const } } : {}) }
  }
  if (kind === 'file') {
    const path = step(payload.filePath ?? payload.path)
    return { kind: 'file', path, name: path.split('/').pop() || '文件', size: 0, mime: '' }
  }
  if (kind === 'ask') {
    return {
      kind: 'ask',
      questionId: step(payload.questionId),
      question: step(payload.question ?? payload.text),
      ...(Array.isArray(payload.options) ? { options: payload.options.filter((one): one is string => typeof one === 'string') } : {}),
    }
  }
  return null
}

class AgentFold {
  readonly view: AgentView = { ...EMPTY_AGENT_VIEW, rounds: [] }
  readonly drafts = new Map<string, Draft>()
  readonly calls = new Map<string, string>()
  current: Draft | null = null



  apply(event: WireEvent): void {
    const payload = event.payload
    switch (event.kind) {
      case 'message.user':
        this.user(event, payload)
        break
      case 'round.started':
        this.start(payload)
        break
      case 'message.assistant':
        if (payload.state === 'start') this.flush(this.draftFor(payload), false)
        break
      case 'task.token': {
        const draft = this.draftFor(payload)
        if (draft) draft.pendingText += step(payload.text)
        break
      }
      case 'task.reasoning':
        this.reasoning(payload)
        break
      case 'tool.call':
        this.call(payload)
        break
      case 'tool.result':
        this.result(payload)
        break
      case 'round.finished':
        this.finish(payload, event.ts)
        break
      case 'message.bubble':
        this.bubble(payload)
        break
      case 'ask.user':
        this.ask(payload)
        break
      case 'deliverable.created':
        this.deliverable(payload)
        break
      case 'preview.ready':
        this.preview(payload)
        break
      case 'task.created':
        this.taskCreated(payload)
        break
      case 'task.status':
        this.status(payload)
        break
      case 'agent.state':
        this.state(payload)
        break
      case 'pet.clip':
        this.clip(payload)
        break
      case 'task.failed':
        this.failed(payload)
        break
      case 'task.finished': {
        const draft = this.view.liveRoundId ? this.drafts.get(this.view.liveRoundId) : null
        if (draft) draft.process.running = false
        break
      }
      case 'task.notice':
        this.notice(payload)
        break
      default:
        break
    }
  }

  draftFor(payload: Record<string, unknown>, fallbackId?: string): Draft | null {
    const id = step(payload.roundId ?? fallbackId ?? '')
    if (!id) return this.current
    let draft = this.drafts.get(id)
    if (!draft) {
      draft = newDraft(id)
      this.drafts.set(id, draft)
      this.view.rounds.push(draft.round)
    }
    this.current = draft
    return draft
  }

  flush(draft: Draft | null, asBubble: boolean): void {
    if (!draft) return
    const value = draft.pendingText.trim()
    draft.pendingText = ''
    if (!value) return
    if (asBubble) draft.round.bubbles.push({ kind: 'text', text: value })
    else draft.process.steps.push({ key: `text-${draft.process.steps.length}`, text: value, tone: 'done' })
  }

  user(event: WireEvent, payload: Record<string, unknown>): void {
    const id = step(payload.roundId ?? payload.messageId)
    if (!id) return
    const draft = this.drafts.get(id) ?? newDraft(id)
    if (!this.drafts.has(id)) {
      this.drafts.set(id, draft)
      this.view.rounds.push(draft.round)
    }
    this.current = draft
    draft.round.user = {
      text: step(payload.text),
      attachments: Array.isArray(payload.attachments) ? payload.attachments.filter((one): one is string => typeof one === 'string') : [],
      at: event.ts,
    }
    for (const round of this.view.rounds) {
      for (const bubble of round.bubbles) {
        if (bubble.kind === 'ask' && !bubble.answer && this.view.ask?.questionId === bubble.questionId) bubble.answer = step(payload.text)
      }
    }
    this.view.ask = null
    this.view.liveRoundId = id
  }

  start(payload: Record<string, unknown>): void {
    const draft = this.draftFor(payload)
    if (draft && !draft.round.process) draft.round.process = draft.process
    if (draft) draft.process.running = true
  }

  reasoning(payload: Record<string, unknown>): void {
    const draft = this.draftFor(payload)
    if (!draft) return
    const last = draft.process.steps[draft.process.steps.length - 1]
    if (last?.key === 'reasoning') last.text += step(payload.text)
    else draft.process.steps.push({ key: 'reasoning', text: step(payload.text), tone: 'run' })
  }

  call(payload: Record<string, unknown>): void {
    const draft = this.draftFor(payload)
    if (!draft) return
    draft.round.process ??= draft.process
    this.flush(draft, false)
    const name = step(payload.name)
    this.calls.set(step(payload.callId), name)
    draft.process.tools.push({ category: categoryOf(name) })
    draft.process.steps.push({
      key: step(payload.callId, `tool-${draft.process.steps.length}`),
      text: stepTextWith(name, (payload.args as Record<string, unknown>) ?? {}),
      tone: 'run',
      ...(Object.keys(payload.args ?? {}).length > 0 ? { detail: JSON.stringify(payload.args) } : {}),
    })
  }

  result(payload: Record<string, unknown>): void {
    const draft = this.draftFor(payload)
    if (!draft) return
    const item = draft.process.steps.find((one: RoundStep) => one.key === step(payload.callId))
    if (item) {
      item.tone = payload.ok === false ? 'fail' : 'done'
      if (payload.ok === false && typeof payload.error === 'string') item.detail = payload.error
      else if (payload.result !== undefined) item.detail = typeof payload.result === 'string' ? payload.result : JSON.stringify(payload.result)
    }
    if (payload.ok === false) draft.process.failed = true
    if (this.calls.get(step(payload.callId)) === 'task.dispatch' && payload.result && typeof payload.result === 'object') {
      const card = payload.result as { taskId?: unknown; title?: unknown }
      if (typeof card.taskId === 'string') {
        draft.round.tasks.push({ id: card.taskId, title: step(card.title, '任务'), status: 'queued', unread: false })
      }
    }
  }

  finish(payload: Record<string, unknown>, at: string): void {
    const draft = this.draftFor(payload)
    if (!draft) return
    draft.round.process ??= draft.process
    this.flush(draft, true)
    draft.process.running = false
    const used = Number(payload.tools ?? payload.toolCalls ?? 0)
    while (draft.process.tools.length < used) draft.process.tools.push({ category: 'file' })
    const took = Number(payload.durationMs ?? payload.duration ?? 0)
    if (Number.isFinite(took) && took > 0) draft.process.durationMs = took
    draft.round.finishedAt = at
    if (payload.ok === false) {
      draft.process.failed = true
      draft.round.status = payload.status === 'cancelled' ? 'cancelled' : 'failed'
      draft.round.category = step(payload.category)
    } else {
      draft.round.status = 'done'
    }
    if (this.view.liveRoundId === draft.round.id) this.view.liveRoundId = null
  }

  bubble(payload: Record<string, unknown>): void {
    const draft = this.draftFor(payload)
    const bubble = bubbleOf(payload)
    if (!draft || !bubble) return
    if (bubble.kind === 'text') draft.pendingText = ''
    if (bubble.kind === 'ask') {
      this.view.ask = { questionId: bubble.questionId, question: bubble.question, ...(bubble.options ? { options: bubble.options } : {}) }
      if (draft.round.bubbles.some((one) => one.kind === 'ask' && one.questionId === bubble.questionId)) return
    }
    if (bubble.kind === 'text' && bubble.id) {
      const existing = draft.round.bubbles.find((one) => one.kind === 'text' && one.id === bubble.id)
      if (existing && existing.kind === 'text') {
        existing.text = bubble.text
        return
      }
    }
    const last = draft.round.bubbles[draft.round.bubbles.length - 1]
    // A finish event or preview.ready may already have added the same bubble.
    if (bubble.kind === 'text' && last?.kind === 'text' && last.text === bubble.text) return
    if (bubble.kind === 'page' && draft.round.bubbles.some((one) => one.kind === 'page' && one.page.id === bubble.page.id)) return
    if (bubble.kind === 'deliverable' && bubble.deliverable.id && draft.round.bubbles.some((one) => one.kind === 'deliverable' && one.deliverable.id === bubble.deliverable.id)) return
    draft.round.bubbles.push(bubble)
  }

  ask(payload: Record<string, unknown>): void {
    const draft = this.draftFor(payload)
    if (!draft) return
    const bubble: Bubble = {
      kind: 'ask',
      questionId: step(payload.questionId),
      question: step(payload.question ?? payload.text),
      ...(Array.isArray(payload.options) ? { options: payload.options.filter((one): one is string => typeof one === 'string') } : {}),
    }
    if (draft.round.bubbles.some((one) => one.kind === 'ask' && one.questionId === bubble.questionId)) return
    draft.round.bubbles.push(bubble)
    this.view.ask = { questionId: bubble.questionId, question: bubble.question, ...(bubble.options ? { options: bubble.options } : {}) }
  }

  /** A server line (a side chat reporting back). It is the whole round. */
  notice(payload: Record<string, unknown>): void {
    const id = step(payload.roundId)
    if (!id) return
    const draft = this.drafts.get(id) ?? newDraft(id)
    if (!this.drafts.has(id)) {
      this.drafts.set(id, draft)
      this.view.rounds.push(draft.round)
    }
    const text = step(payload.text)
    if (text === '' || draft.round.bubbles.some((one) => one.kind === 'notice' && one.text === text)) return
    const refTaskId = step(payload.refTaskId)
    draft.round.bubbles.push({ kind: 'notice', text, refTaskId: refTaskId === '' ? null : refTaskId })
    draft.round.status = 'done'
    draft.round.process = null
    this.current = draft
  }
  deliverable(payload: Record<string, unknown>): void {
    const draft = this.draftFor(payload)
    if (!draft) return
    const id = step(payload.deliverableId)
    if (id && draft.round.bubbles.some((one) => one.kind === 'deliverable' && one.deliverable.id === id)) return
    draft.round.bubbles.push({
      kind: 'deliverable',
      deliverable: {
        id: step(payload.deliverableId),
        name: step(payload.name, '文件'),
        path: step(payload.path),
        size: typeof payload.size === 'number' ? payload.size : 0,
        mime: step(payload.mime),
      },
    })
  }

  preview(payload: Record<string, unknown>): void {
    const draft = this.draftFor(payload)
    if (!draft) return
    const id = step(payload.pageId ?? payload.url)
    if (draft.round.bubbles.some((one) => one.kind === 'page' && one.page.id === id)) return
    draft.round.bubbles.push({
      kind: 'page',
      page: { id: step(payload.pageId ?? payload.url), title: step(payload.title, '网页'), version: typeof (payload.pageVersion ?? payload.version) === 'number' ? Number(payload.pageVersion ?? payload.version) : 1, kind: 'page' },
    })
  }

  taskCreated(payload: Record<string, unknown>): void {
    const parent = this.drafts.get(step(payload.parentId)) ?? this.current
    if (!parent) return
    const card: TaskCard = { id: step(payload.taskId), title: step(payload.title ?? payload.prompt, '任务'), status: 'queued', unread: false }
    parent.round.tasks.push(card)
  }

  status(payload: Record<string, unknown>): void {
    const status = step(payload.status)
    this.view.status = status
    for (const round of this.view.rounds) {
      for (const card of round.tasks) if (card.id === step(payload.taskId)) card.status = status
    }
    if ((status === 'cancelled' || status === 'failed') && this.view.liveRoundId) {
      const draft = this.drafts.get(this.view.liveRoundId)
      if (draft) {
        draft.process.running = false
        draft.round.status = status === 'cancelled' ? 'cancelled' : 'failed'
        if (status === 'cancelled') draft.round.category = 'stopped'
      }
    }
  }

  state(payload: Record<string, unknown>): void {
    const state = step(payload.state)
    if (STATES[state]) this.view.state = state as AgentState
    this.view.tool = AGENT_TOOLS[step(payload.tool)] ? (step(payload.tool) as ToolCategory) : null
    this.view.target = targetOf(payload.target)
  }

  clip(payload: Record<string, unknown>): void {
    const name = step(payload.clip)
    if (!name) return
    this.view.clip = { name, url: name, kind: 'video' }
    this.view.clipMode = payload.mode === 'once' ? 'once' : 'loop'
  }

  failed(payload: Record<string, unknown>): void {
    const draft = this.view.liveRoundId ? this.drafts.get(this.view.liveRoundId) : null
    if (!draft) return
    draft.process.running = false
    draft.process.failed = true
    draft.round.status = 'failed'
    draft.round.category = step(payload.category)
    if (step(payload.message)) draft.process.steps.push({ key: 'failure', text: step(payload.message), tone: 'fail' })
  }
}

/** Fold in order; unknown kinds and extra fields are ignored on purpose. */
export function foldAgentEvents(events: readonly WireEvent[]): AgentView {
  const fold = new AgentFold()
  for (const event of events) fold.apply(event)
  return fold.view
}

/** Clips come by name; resolve against the pet's own library. */
export function resolveClip(clips: AgentClip[], clipName: string | null): AgentClip | null {
  if (!clipName) return null
  if (clipName.startsWith('/')) return clips.find((clip) => clip.url === clipName) ?? { name: clipName, url: clipName, kind: 'video' }
  const base = clipName.replace(/\.(mp4|webm|jpe?g|png)$/i, '')
  const matched = clips.find((clip) => clip.name === clipName || clip.name === base)
  if (matched) return matched
  if (CLIP_NAMES[base]) {
    const alias = clips.find((clip) => clip.name.startsWith(base))
    if (alias) return alias
  }
  return null
}

interface AgentFoldCache {
  task: string | null
  fold: AgentFold
  seq: number
}

/**
 * Fold only the events that arrived since the last render. The fold mutates its
 * view in place, so hand consumers a fresh top-level object.
 */
export function useAgentFold(stream: { events: readonly WireEvent[]; version: number }, taskId: string | null): AgentView {
  const cache = useRef<AgentFoldCache | null>(null)
  return useMemo(() => {
    let current = cache.current
    if (!current || current.task !== taskId || (stream.events.length === 0 && current.seq > 0)) {
      current = { task: taskId, fold: new AgentFold(), seq: 0 }
      cache.current = current
    }
    const fold = current
    for (const event of stream.events) {
      if (event.seq <= fold.seq) continue
      fold.fold.apply(event)
      fold.seq = event.seq
    }
    return { ...fold.fold.view, rounds: [...fold.fold.view.rounds] }
  }, [stream.events, stream.version, taskId])
}
