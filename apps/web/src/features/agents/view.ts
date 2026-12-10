/**
 * Folds a conversation's task events into rounds and bubbles. The wire keeps
 * tool noise in one folded block per round; only text after the last tool call
 * becomes a message bubble (docs/api.md, "轮次和消息气泡").
 */
import { roundCategory, splitReaction, toolText, type RecommendCard } from '@cellar/shared'
import { useMemo, useRef } from 'react'
import type { WireEvent } from '@/lib/task-view'
import type { Deliverable } from '@/lib/types'

import { liveStatus, parseCard } from './model'
import type { ActivityTarget, AgentClip, AgentState, Ask, Bubble, DeliveryState, Round, RoundProcess, RoundStep, TaskCard, ToolCategory } from './model'

export interface AgentView {
  rounds: Round[]
  liveRoundId: string | null
  state: AgentState
  tool: ToolCategory | null
  target: ActivityTarget | null
  clip: { seq: number; name: string; mode: 'loop' | 'once'; transformId?: string; minPlayMs?: number } | null
  ask: Ask | null
  status: string | null
  seen: { messageId: string; agentId: string; at: string } | null
  deliveries: Map<string, DeliveryState>
  bubbleDeliveries: Map<string, DeliveryState>
  removedBubbles: Set<string>
  deliveryVersion: number
}

export const EMPTY_AGENT_VIEW: AgentView = {
  rounds: [],
  liveRoundId: null,
  state: 'idle',
  tool: null,
  target: null,
  clip: null,
  ask: null,
  status: null,
  seen: null,
  deliveries: new Map(),
  bubbleDeliveries: new Map(),
  removedBubbles: new Set(),
  deliveryVersion: 0,
}

const STATES: Record<string, true> = { idle: true, working: true, waiting: true }
const CLIP_NAMES: Record<string, true> = { idle: true, work: true }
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
  if (name === 'web_search' || name === 'web_fetch' || name === 'catalog_search' || name.startsWith('browser_')) {
    return name === 'browser_open' ? 'browser' : 'search'
  }
  if (name === 'shell_run' || name === 'python_run' || name === 'file_write' || name === 'file_edit') return 'code'
  if (name.startsWith('file_') || name === 'deliver') return 'file'
  return 'file'
}

/**
 * The Agent's own scratch folder. Its file names mean nothing to the reader,
 * so a step there never names the file; `.work/context` holds folded history.
 */
function scratch(args: Record<string, unknown>): 'context' | 'other' | null {
  const file = args.path ?? args.file
  if (typeof file !== 'string') return null
  const parts = file.split('/')
  const at = parts.indexOf('.work')
  if (at < 0) return null
  return parts[at + 1] === 'context' ? 'context' : 'other'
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
  if (typeof file === 'string') return scratch(args) ? '' : (file.split('/').pop()?.slice(0, 60) ?? '')
  if (typeof args.ref === 'string') return args.ref.split('/').slice(-2).join('/').slice(0, 60)
  const connector = args.connector ?? args.server
  if (typeof connector === 'string') return connector.slice(0, 60)
  if (typeof args.query === 'string') return args.query.slice(0, 60)
  return ''
}

function stepTextWith(name: string, args: Record<string, unknown>): string {
  if (name === 'image_generate') return `在画 ${step(args.prompt).slice(0, 24)}`
  if (scratch(args) === 'context') return liveStatus('working', 'context')
  const object = objectOf(args)
  if (!object) return toolText(name).running
  if (name === 'web_fetch' || name === 'browser_open') return `在开 ${object}`
  if (name === 'web_search') return `在查 ${object}`
  if (name === 'catalog_search') return `在翻 ${object}`
  if (name === 'catalog_install') return `在装 ${object}`
  if (name === 'file_read') return `在看 ${object}`
  if (name === 'file_write' || name === 'file_edit') return `在写 ${object}`
  if (name === 'deliver') return `在交 ${object}`
  return toolText(name).running
}

interface Draft {
  round: Round
  process: RoundProcess
  /** Text after the last tool call becomes a bubble; earlier text is process.
   * Keyed by message so the loop and a foreground line cannot glue together. */
  pending: Map<string, string>
  /** Only the round's first text carries the reaction line. */
  reactionChecked: boolean
}

function newDraft(id: string): Draft {
  return {
    round: { id, user: null, process: null, status: 'running', bubbles: [], tasks: [] },
    process: { steps: [], tools: [], durationMs: 0, failed: false, running: true },
    pending: new Map(),
    reactionChecked: false,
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
    const card = parseCard(payload.card)
    if (!value && !card) return null
    return { kind: 'text', text: value, ...(card ? { card } : {}), ...(step(payload.messageId) ? { id: step(payload.messageId) } : {}) }
  }
  if (kind === 'page') {
    const page = pageOf(payload)
    return page ? { kind: 'page', page } : null
  }
  if (kind === 'deliverable') {
    const deliverable: Deliverable = {
      id: step(payload.deliverableId) || undefined,
      name: step(payload.text ?? payload.name, '文件'),
      path: step(payload.filePath),
      size: typeof payload.deliverableSize === 'number' ? payload.deliverableSize : 0,
      mime: step(payload.deliverableMime),
    }
    const id = step(payload.messageId)
    if (deliverable.mime.startsWith('image/')) return { kind: 'image', imageId: id, prompt: '', count: 1, status: 'running', done: 1, images: [deliverable], ...(id ? { id } : {}) }
    const page = pageOf(payload)
    return { kind: 'deliverable', deliverable, ...(id ? { id } : {}), ...(page ? { page: { ...page, kind: 'deliverable' as const } } : {}) }
  }
  if (kind === 'file') {
    const path = step(payload.filePath ?? payload.path)
    return { kind: 'file', path, name: path.split('/').pop() || '文件', size: 0, mime: '' }
  }
  if (kind === 'owner_ask') {
    return { kind: 'owner_ask', requestId: step(payload.questionId), question: step(payload.text), ...(step(payload.messageId) ? { id: step(payload.messageId) } : {}) }
  }
  if (kind === 'ask') {
    return {
      kind: 'ask',
      questionId: step(payload.questionId),
      question: step(payload.question ?? payload.text),
      ...(Array.isArray(payload.options) ? { options: payload.options.filter((one): one is string => typeof one === 'string') } : {}),
      ...(payload.recommend && typeof payload.recommend === 'object' ? { recommend: payload.recommend as RecommendCard } : {}),
      ...(parseCard(payload.card) ? { card: parseCard(payload.card) } : {}),
      ...(step(payload.messageId) ? { id: step(payload.messageId) } : {}),
    }
  }
  return null
}

class AgentFold {
  readonly view: AgentView = { ...EMPTY_AGENT_VIEW, rounds: [], deliveries: new Map(), bubbleDeliveries: new Map(), removedBubbles: new Set() }
  readonly drafts = new Map<string, Draft>()
  readonly calls = new Map<string, string>()
  current: Draft | null = null



  apply(event: WireEvent): void {
    const payload = event.payload
    switch (event.kind) {
      case 'message.user':
        this.user(event, payload)
        break
      case 'delivery.updated':
        this.delivery(payload)
        break
      case 'round.started':
        this.start(payload, event.ts)
        break
      case 'message.reaction':
        this.react(payload)
        break
      case 'message.removed': {
        const draft = this.draftFor(payload)
        if (draft) {
          draft.pending.clear()
          draft.round.bubbles = draft.round.bubbles.filter((one) => one.kind !== 'text')
        }
        break
      }
      case 'message.assistant':
        if (payload.state === 'start') this.flush(this.draftFor(payload), false, step(payload.messageId) || undefined)
        break
      case 'task.token': {
        const draft = this.draftFor(payload)
        const message = step(payload.messageId)
        if (draft) draft.pending.set(message, (draft.pending.get(message) ?? '') + step(payload.text))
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
        this.stamp(payload, event.ts)
        break
      case 'message.seen': {
        const messageId = step(payload.messageId)
        for (const round of this.view.rounds) if (round.user?.messageId === messageId) round.user.read = true
        this.view.seen = { messageId, agentId: step(payload.agentId), at: event.ts }
        break
      }
      case 'message.read': {
        const seq = typeof payload.seq === 'number' ? payload.seq : 0
        for (const round of this.view.rounds) if (round.user?.messageSeq !== undefined && round.user.messageSeq <= seq && round.user.senderId !== step(payload.readerId)) round.user.read = true
        break
      }
      case 'message.bubble':
        this.bubble(payload)
        this.stamp(payload, event.ts)
        break
      case 'message.bubble.removed': {
        const messageId = step(payload.messageId)
        if (!messageId) break
        this.view.removedBubbles.add(messageId)
        for (const round of this.view.rounds) round.bubbles = round.bubbles.filter((bubble) => bubble.id !== messageId)
        break
      }
      case 'ask.user':
        this.ask(payload)
        this.stamp(payload, event.ts)
        break
      case 'deliverable.created':
        this.deliverable(payload)
        this.stamp(payload, event.ts)
        break
      case 'image.pending':
        this.imagePending(payload)
        this.stamp(payload, event.ts)
        break
      case 'image.progress':
        this.imageProgress(payload)
        break
      case 'image.ready':
        this.imageReady(payload)
        break
      case 'image.failed':
        this.imageFailed(payload)
        break
      case 'preview.ready':
        this.preview(payload)
        this.stamp(payload, event.ts)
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
        this.clip(payload, event.seq)
        break
      case 'task.failed':
        this.failed(payload)
        break
      case 'task.finished': {
        const draft = this.view.liveRoundId ? this.drafts.get(this.view.liveRoundId) : null
        if (draft) draft.process.running = false
        this.view.seen = null
        break
      }
      case 'task.notice':
        this.notice(payload, event.ts)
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

  /**
   * A round born from a lone bubble-like event has no round.started; without a
   * time it sorts as "just sent" and sinks below every dated round.
   */
  stamp(payload: Record<string, unknown>, at: string): void {
    const round = this.draftFor(payload)?.round
    if (round && !round.at && !round.user?.at) round.at = at
  }

  flush(draft: Draft | null, asBubble: boolean, only?: string): void {
    if (!draft) return
    const raw = (only === undefined ? [...draft.pending.values()].join('') : draft.pending.get(only) ?? '').trim()
    if (only === undefined) draft.pending.clear()
    else draft.pending.delete(only)
    if (!raw) return
    const parsed = draft.reactionChecked ? { body: raw, emoji: undefined } : splitReaction(raw, true)
    if (!draft.reactionChecked) draft.reactionChecked = true
    const value = (parsed.emoji ? parsed.body : raw).trim()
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
      id: step(payload.messageId),
      text: step(payload.text),
      attachments: Array.isArray(payload.attachments) ? payload.attachments.filter((one): one is string => typeof one === 'string') : [],
      reactions: [],
      at: event.ts,
      ...(typeof payload.clientId === 'string' ? { clientId: payload.clientId } : {}),
      messageId: step(payload.messageId),
      ...(typeof payload.senderId === 'string' ? { senderId: payload.senderId } : {}),
      ...(typeof payload.seq === 'number' ? { messageSeq: payload.seq } : {}),
      ...(typeof payload.originChannel === 'string' ? { originChannel: payload.originChannel } : {}),
      read: false,
    }
    for (const round of this.view.rounds) {
      for (const bubble of round.bubbles) {
        if ((bubble.kind === 'text' || bubble.kind === 'ask') && bubble.card?.kind === 'quick') bubble.expired = true
        if (bubble.kind === 'ask' && !bubble.answer && this.view.ask?.questionId === bubble.questionId) bubble.answer = step(payload.text)
      }
    }
    this.view.ask = null
    this.view.liveRoundId = id
  }

  delivery(payload: Record<string, unknown>): void {
    const id = step(payload.roundId)
    const status = step(payload.status)
    const channel = step(payload.channel)
    if (!id || !channel || !['queued', 'sending', 'sent', 'failed'].includes(status)) return
    this.view.deliveryVersion += 1
    const state: DeliveryState = {
      status: status as DeliveryState['status'],
      sent: typeof payload.sent === 'number' ? payload.sent : 0,
      total: typeof payload.total === 'number' ? payload.total : 0,
      channel,
      ...(typeof payload.category === 'string' ? { category: payload.category } : {}),
      ...(typeof payload.code === 'string' ? { code: payload.code } : {}),
      ...(typeof payload.attempts === 'number' ? { attempts: payload.attempts } : {}),
      ...(payload.lastAttemptAt === null || typeof payload.lastAttemptAt === 'string' ? { lastAttemptAt: payload.lastAttemptAt } : {}),
      ...(typeof payload.canRetry === 'boolean' ? { canRetry: payload.canRetry } : {}),
    }
    const messageId = step(payload.messageId)
    if (messageId !== '') {
      this.view.bubbleDeliveries.set(messageId, state)
    } else {
      this.view.deliveries.set(id, state)
    }
    const round = this.view.rounds.find((one) => one.id === id)
    if (!round) return
    if (messageId !== '') {
      const bubble = round.bubbles.find((one) => one.id === messageId)
      if (bubble) bubble.delivery = state
    } else round.delivery = state
  }

  react(payload: Record<string, unknown>): void {
    const id = step(payload.messageId)
    const agentId = step(payload.agentUserId)
    const emoji = step(payload.emoji)
    if (!id || !agentId || !emoji) return
    const draft = [...this.drafts.values()].find((one) => one.round.user?.id === id)
    if (!draft?.round.user) return
    const reactions = draft.round.user.reactions.filter((one) => one.agent.userId !== agentId)
    draft.round.user.reactions = [...reactions, { emoji, agent: { userId: agentId, name: step(payload.agentName), image: typeof payload.image === 'string' ? payload.image : null } }]
  }

  start(payload: Record<string, unknown>, at: string): void {
    const draft = this.draftFor(payload)
    if (!draft) return
    draft.round.at ??= at
    if (!draft.round.process) draft.round.process = draft.process
    draft.process.running = true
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
    if (this.calls.get(step(payload.callId)) === 'task_dispatch' && payload.result && typeof payload.result === 'object') {
      const card = payload.result as { taskId?: unknown; title?: unknown }
      if (typeof card.taskId === 'string') {
        draft.round.tasks.push({ id: card.taskId, title: step(card.title, '一件事'), status: 'queued', unread: false })
      }
    }
  }

  finish(payload: Record<string, unknown>, at: string): void {
    const draft = this.draftFor(payload)
    if (!draft) return
    draft.round.process ??= draft.process
    // One writer's text per bubble; never merge the loop and a foreground line.
    for (const message of [...draft.pending.keys()]) this.flush(draft, true, message)
    draft.process.running = false
    const used = Number(payload.tools ?? payload.toolCalls ?? 0)
    while (draft.process.tools.length < used) draft.process.tools.push({ category: 'file' })
    const took = Number(payload.durationMs ?? payload.duration ?? 0)
    if (Number.isFinite(took) && took > 0) draft.process.durationMs = took
    draft.round.finishedAt = at
    if (this.view.seen?.messageId === draft.round.user?.messageId || this.view.liveRoundId === draft.round.id) this.view.seen = null
    if (payload.ok === false) {
      draft.process.failed = true
      draft.round.status = payload.status === 'cancelled' ? 'cancelled' : 'failed'
      draft.round.category = step(payload.category)
      const error = step(payload.error)
      draft.round.error = error === '' ? null : error
      if (error !== '' && !draft.process.steps.some((one) => one.key === 'failure')) {
        draft.process.steps.push({ key: 'failure', text: error, tone: 'fail' })
      }
    } else {
      draft.round.status = 'done'
    }
    if (this.view.liveRoundId === draft.round.id) this.view.liveRoundId = null
  }

  bubble(payload: Record<string, unknown>): void {
    const draft = this.draftFor(payload)
    const bubble = bubbleOf(payload)
    if (bubble && step(payload.channel) !== '') bubble.channel = step(payload.channel)
    if (!draft) return
    if (step(payload.type ?? payload.kind) === 'text' && step(payload.channel) === '') {
      draft.pending.clear()
      // Text already flushed before a tool call moves into the final bubble.
      draft.process.steps = draft.process.steps.filter((one) => !one.key.startsWith('text-'))
    }
    if (!bubble) return
    if (bubble.kind === 'ask' && bubble.card) {
      if (!draft.round.bubbles.some((one) => one.id === bubble.id)) draft.round.bubbles.push(bubble)
      return
    }
    if (bubble.kind === 'ask') {
      // ask.user carries the options; the follow-up bubble may not.
      const options = bubble.options ?? (this.view.ask?.questionId === bubble.questionId ? this.view.ask.options : undefined)
      const recommend = bubble.recommend ?? (this.view.ask?.questionId === bubble.questionId ? this.view.ask.recommend : undefined)
      this.view.ask = { questionId: bubble.questionId, question: bubble.question, ...(options ? { options } : {}), ...(recommend ? { recommend } : {}) }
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
      ...(payload.recommend && typeof payload.recommend === 'object' ? { recommend: payload.recommend as RecommendCard } : {}),
    }
    this.view.ask = { questionId: bubble.questionId, question: bubble.question, ...(bubble.options ? { options: bubble.options } : {}), ...(bubble.recommend ? { recommend: bubble.recommend } : {}) }
    if (draft.round.bubbles.some((one) => one.kind === 'ask' && one.questionId === bubble.questionId)) return
    draft.round.bubbles.push(bubble)
  }

  /** A server line (a side chat reporting back). It is the whole round. */
  notice(payload: Record<string, unknown>, at: string): void {
    const id = step(payload.roundId)
    if (!id) return
    const existing = this.drafts.has(id)
    const draft = this.drafts.get(id) ?? newDraft(id)
    draft.round.at ??= at
    if (!existing) {
      this.drafts.set(id, draft)
      this.view.rounds.push(draft.round)
    }
    const text = step(payload.text)
    if (text === '' || draft.round.bubbles.some((one) => one.kind === 'notice' && one.text === text)) return
    const refTaskId = step(payload.refTaskId)
    const mid = step(payload.messageId)
    draft.round.bubbles.push({ kind: 'notice', text, ...(mid !== '' ? { id: mid } : {}), refTaskId: refTaskId === '' ? null : refTaskId, ...(payload.tone === 'warn' ? { tone: 'warn' as const } : {}), ...(typeof payload.href === 'string' && payload.href !== '' ? { href: payload.href } : {}) })
    if (!existing) {
      draft.round.status = 'done'
      draft.round.process = null
      this.current = draft
    }
  }
  deliverable(payload: Record<string, unknown>): void {
    const draft = this.draftFor(payload)
    if (!draft) return
    const id = step(payload.deliverableId)
    if (id && draft.round.bubbles.some((one) => (one.kind === 'deliverable' && one.deliverable.id === id) || (one.kind === 'image' && one.images.some((image) => image.id === id)))) return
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


  imagePending(payload: Record<string, unknown>): void {
    const draft = this.draftFor(payload)
    const imageId = step(payload.imageId)
    if (!draft || !imageId || draft.round.bubbles.some((one) => one.kind === 'image' && one.imageId === imageId)) return
    draft.round.bubbles.push({ kind: 'image', imageId, prompt: step(payload.prompt), count: Math.max(1, Number(payload.count) || 1), status: 'queued', done: 0, images: [] })
  }

  imageProgress(payload: Record<string, unknown>): void {
    const bubble = this.#image(payload)
    if (!bubble || bubble.status === 'failed') return
    bubble.position = typeof payload.position === 'number' ? payload.position : null
    if (typeof payload.done === 'number') bubble.done = payload.done
    bubble.status = (bubble.done ?? 0) > 0 ? 'running' : 'queued'
  }

  imageReady(payload: Record<string, unknown>): void {
    const bubble = this.#image(payload)
    const id = step(payload.deliverableId)
    if (!bubble || !id) return
    if (!bubble.images.some((one) => one.id === id)) {
      bubble.images.push({ id, name: step(payload.name, '图片'), path: '', size: typeof payload.size === 'number' ? payload.size : 0, mime: step(payload.mime, 'image/png') })
    }
    bubble.done = bubble.images.length
    bubble.status = 'running'
  }

  imageFailed(payload: Record<string, unknown>): void {
    const bubble = this.#image(payload)
    if (!bubble) return
    bubble.status = 'failed'
    bubble.error = step(payload.message, '没画出来')
  }

  #image(payload: Record<string, unknown>) {
    const draft = this.draftFor(payload)
    const imageId = step(payload.imageId)
    const bubble = draft?.round.bubbles.find((one) => one.kind === 'image' && one.imageId === imageId)
    return bubble?.kind === 'image' ? bubble : undefined
  }
  taskCreated(payload: Record<string, unknown>): void {
    const parent = this.drafts.get(step(payload.parentId)) ?? this.current
    if (!parent) return
    const card: TaskCard = { id: step(payload.taskId), title: step(payload.title ?? payload.prompt, '一件事'), status: 'queued', unread: false }
    parent.round.tasks.push(card)
  }

  status(payload: Record<string, unknown>): void {
    const status = step(payload.status)
    const live = this.view.liveRoundId ? this.drafts.get(this.view.liveRoundId) : null
    if (status === 'cancelled' || ((status === 'failed' || status === 'done' || status === 'waiting_user') && live?.round.status !== 'running')) this.view.seen = null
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

  clip(payload: Record<string, unknown>, seq: number): void {
    const name = step(payload.clip)
    const at = Date.parse(step(payload.since))
    if (!name || !Number.isFinite(at) || at < Date.now() - 15_000) return
    this.view.clip = {
      seq,
      name,
      mode: payload.mode === 'once' ? 'once' : 'loop',
      ...(step(payload.transformId) ? { transformId: step(payload.transformId) } : {}),
      ...(typeof payload.minPlayMs === 'number' && payload.minPlayMs > 0 ? { minPlayMs: payload.minPlayMs } : {}),
    }
  }

  failed(payload: Record<string, unknown>): void {
    const draft = this.view.liveRoundId ? this.drafts.get(this.view.liveRoundId) : null
    if (!draft) return
    if (draft.round.status !== 'running') this.view.seen = null
    draft.process.running = false
    draft.process.failed = true
    draft.round.status = 'failed'
    draft.round.category = roundCategory('failed', step(payload.category)) ?? null
    if (step(payload.message)) draft.round.error = step(payload.message)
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
