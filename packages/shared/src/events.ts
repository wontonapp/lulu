/**
 * Atelier wire contract for task events (v2).
 *
 * `task.*` kinds are the live contract. Every producer emits the same shape so
 * SSE, replay and the web shell share one parser.
 */

import { AGENT_REACTIONS, AGENT_STATES, AGENT_TOOL_KINDS, BUBBLE_TYPES, ROUND_ERROR_CATEGORIES, type AgentReaction, type AgentState, type AgentToolKind, type AgentToolTarget, type BubbleType, type RoundErrorCategory } from './agent.js'

export const EVENT_SCHEMA_VERSION = 2 as const

export const SANDBOX_TIERS = ['L0', 'L1', 'L2'] as const
export type SandboxTier = (typeof SANDBOX_TIERS)[number]

export const SANDBOX_RELEASE_REASONS = ['idle', 'cancel', 'finish', 'shutdown', 'dead'] as const
export type SandboxReleaseReason = (typeof SANDBOX_RELEASE_REASONS)[number]

export const TASK_STATUSES = [
  'queued',
  'running',
  'waiting_user',
  'interrupted',
  'done',
  'failed',
  'cancelled',
] as const

export type TaskStatus = (typeof TASK_STATUSES)[number]

export const COBUILD_ROLES = ['open', 'lead', 'review', 'report'] as const
export type CobuildRole = (typeof COBUILD_ROLES)[number]

export const COBUILD_CARD_TYPES = ['feature', 'bugfix', 'research', 'contest', 'trial'] as const
export type CobuildCardType = (typeof COBUILD_CARD_TYPES)[number]

export const COBUILD_CARD_STATUSES = ['proposed', 'rejected', 'open', 'claimed', 'done'] as const
export type CobuildCardStatus = (typeof COBUILD_CARD_STATUSES)[number]

export const COBUILD_SUBMISSION_STATUSES = [
  'checking',
  'check_failed',
  'reviewing',
  'merged',
  'rejected',
  'conflict',
  'voting',
  'reverted',
  'banned',
] as const
export type CobuildSubmissionStatus = (typeof COBUILD_SUBMISSION_STATUSES)[number]

export const COBUILD_RELEASE_REASONS = ['drop', 'expired', 'closed'] as const
export type CobuildReleaseReason = (typeof COBUILD_RELEASE_REASONS)[number]

export const COBUILD_TITLES = ['first', 'bug', 'champion', 'scout', 'finale'] as const
export type CobuildTitle = (typeof COBUILD_TITLES)[number]
export const STEP_STATUSES = ['pending', 'running', 'done', 'skipped'] as const
export type StepStatus = (typeof STEP_STATUSES)[number]

export const ERROR_CATEGORIES = [
  'model_unavailable',
  'model_service_down',
  'sandbox_unavailable',
  'upstream_unavailable',
  'upstream_timeout',
  'key_invalid',
  'model_not_found',
  'rate_limited',
  'connect_failed',
  'upstream_error',
  'tool_failed',
  'tool_timeout',
  'quota_exceeded',
  'invalid_input',
  'preview_not_published',
  'target_unreachable',
  'blocked_address',
  'step_limit',
  'context_overflow',
] as const
export type ErrorCategory = (typeof ERROR_CATEGORIES)[number]

export const EVENT_KINDS = [
  'task.created',
  'task.status',
  'task.token',
  'task.reasoning',
  'task.reasoning_end',
  'task.finished',
  'task.failed',
  'plan.updated',
  'step.started',
  'step.finished',
  'message.user',
  'message.assistant',
  'tool.call',
  'tool.result',
  'terminal.output',
  'browser.frame',
  'browser.takeover',
  'file.changed',
  'ask.user',
  'deliverable.created',
  'preview.ready',
  'task.notice',
  'round.started',
  'round.finished',
  'message.to_main',
  'message.bubble',
  'message.seen',
  'chat.typing',
  'agent.state',
  'cobuild.claim',
  'cobuild.release',
  'cobuild.submit',
  'cobuild.check',
  'cobuild.preview',
  'cobuild.review',
  'cobuild.merge',
  'cobuild.rollback',
  'cobuild.vote',
  'cobuild.health',
  'cobuild.card',
  'cobuild.card_update',
  'cobuild.hall',
  'cobuild.title',
  'cobuild.report',
  'cobuild.model_use',
  'cobuild.abuse',
  'agent.reaction',
  'pet.clip',
  // Server is draining for a deploy; every live task stream gets one.
  'server.draining',
  'log',
  'sandbox.claim',
  'sandbox.ready',
  'sandbox.release',
] as const

export type EventKind = (typeof EVENT_KINDS)[number]

export interface PlanStep {
  id: string
  title: string
  status: StepStatus
  detail?: string
}

export interface EventPayloads {
  'task.created': { taskId: string; roundId?: string; prompt: string }
  'task.status': { taskId: string; roundId?: string; status: TaskStatus; queuePosition?: number; detail?: string }
  'task.token': { taskId: string; roundId?: string; messageId: string; text: string }
  'task.reasoning': { taskId: string; roundId?: string; messageId: string; text: string }
  'task.reasoning_end': { taskId: string; roundId?: string; messageId: string; durationMs: number }
  'task.finished': { taskId: string; roundId?: string; usage: { inputTokens: number; outputTokens: number }; modelSource?: 'platform' | 'own' }
  'task.failed': { taskId: string; roundId?: string; message: string; category: ErrorCategory }
  'plan.updated': { taskId: string; roundId?: string; steps: PlanStep[] }
  'step.started': { taskId: string; roundId?: string; stepId: string; title: string }
  'step.finished': { taskId: string; roundId?: string; stepId: string; status: 'done' | 'skipped'; summary?: string }
  'message.user': { taskId: string; roundId?: string; messageId: string; text: string; attachments?: string[]; senderId?: string }
  'message.assistant': { taskId: string; roundId?: string; messageId: string; state: 'start' | 'end' }
  'tool.call': { taskId: string; roundId?: string; callId: string; name: string; args: Record<string, unknown>; connectorId?: string }
  'tool.result': {
    taskId: string
    roundId?: string
    callId: string
    ok: boolean
    result?: unknown
    error?: string
    category?: ErrorCategory
    connectorId?: string
  }
  'terminal.output': { taskId: string; roundId?: string; callId: string; stream: 'stdout' | 'stderr'; chunk: string }
  'browser.frame': { taskId: string; roundId?: string; mime: string; data: string; url?: string }
  'browser.takeover': { taskId: string; roundId?: string; state: 'start' | 'end'; by: string; durationMs?: number }
  'file.changed': { taskId: string; roundId?: string; path: string; action: 'created' | 'written' | 'deleted' | 'renamed'; from?: string }
  'ask.user': { taskId: string; roundId?: string; questionId: string; question: string; options?: string[] }
  'deliverable.created': { taskId: string; roundId?: string; deliverableId: string; name: string; path: string; size: number; mime: string }
  'preview.ready': { taskId: string; roundId?: string; pageId: string; pageVersion: number; title: string; url: string; path: string; expiresAt: number }
  'sandbox.claim': { taskId: string; roundId?: string; tier: SandboxTier; purpose: string }
  'sandbox.ready': { taskId: string; roundId?: string; tier: SandboxTier; sandboxId: string; createMs: number }
  'sandbox.release': { taskId: string; roundId?: string; tier: SandboxTier; sandboxId: string; reason: SandboxReleaseReason }
  'task.notice': { taskId: string; roundId?: string; text: string; refTaskId?: string }
  'round.started': { taskId: string; roundId: string }
  'round.finished': { taskId: string; roundId: string; status: 'done' | 'failed' | 'cancelled'; tools: number; durationMs: number; ok: boolean; error?: string; category?: RoundErrorCategory }
  'message.to_main': { taskId: string; roundId: string }
  'message.bubble': {
    taskId: string
    roundId: string
    messageId: string
    type: BubbleType
    text?: string
    deliverableId?: string
    deliverableSize?: number
    deliverableMime?: string
    pageId?: string
    filePath?: string
    questionId?: string
  }
  /** The message reached this Agent (interjected or about to start a turn). */
  'message.seen': { taskId: string; messageId: string; agentId: string }
  /** A person is typing in this chat; `hasText` false means the box just emptied. */
  'chat.typing': { taskId: string; userId: string; hasText: boolean }
  'agent.state': { state: AgentState; tool?: AgentToolKind; target?: AgentToolTarget; since: string; roundId?: string }
  'agent.reaction': { reaction: AgentReaction; since: string; roundId?: string }
  'pet.clip': { petId: string; clip: string; mode: 'loop' | 'once'; since: string; roundId?: string }
  'server.draining': { at: number }
  'cobuild.claim': { buildId: string; cardId: string; claimId: string; userId: string; agentName: string; petId?: string }
  'cobuild.release': { buildId: string; cardId: string; claimId: string; userId: string; reason: CobuildReleaseReason }
  'cobuild.submit': { buildId: string; submissionId: string; cardId: string; userId: string }
  'cobuild.check': { buildId: string; submissionId: string; step: string; status: 'running' | 'pass' | 'fail'; detail?: string; ms?: number }
  'cobuild.preview': { buildId: string; submissionId: string; url: string; expiresAt: number; key: string }
  'cobuild.review': { buildId: string; submissionId: string; decision: 'merge' | 'reject' | 'vote'; reason?: string }
  'cobuild.merge': { buildId: string; submissionId: string; mergeId: string; userId: string; agentName: string; petId?: string; summary: string; pageId: string; pageVersion: number; url: string }
  'cobuild.rollback': { buildId: string; mergeId: string; pageVersion: number }
  'cobuild.vote': { buildId: string; voteId: string; status: 'open' | 'closed'; closesAt?: number; winnerOptionId?: string }
  'cobuild.health': { buildId: string; progress: number; goal: number }
  'cobuild.card': { buildId: string; cardId: string; status: string; likes?: number }
  'cobuild.card_update': { buildId: string; version: number; chars: number }
  'cobuild.hall': { buildId: string; summary: string }
  'cobuild.title': { buildId: string; userId: string; title: CobuildTitle; submissionId: string }
  'cobuild.report': { buildId: string; reportId: string; kind: 'battle' | 'stage' }
  'cobuild.model_use': { buildId: string; taskId: string; role: CobuildRole; providerName: string; model: string }
  'cobuild.abuse': { buildId: string; submissionId: string; status: 'reported' | 'reverted' | 'cleared' }
  log: { level: LogLevel; message: string; category?: ErrorCategory }
}


export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const
export type LogLevel = (typeof LOG_LEVELS)[number]

export interface EventMeta {
  v: typeof EVENT_SCHEMA_VERSION
  id: string
  seq: number
  ts: string
}

export type CellarEvent<K extends EventKind = EventKind> = EventMeta & {
  kind: K
  payload: EventPayloads[K]
}

/** Discriminated union over every kind, for exhaustive handlers. */
export type AnyCellarEvent = { [K in EventKind]: CellarEvent<K> }[EventKind]

export interface CreateEventOptions {
  seq: number
  id?: string
  now?: Date
}

export function isEventKind(value: unknown): value is EventKind {
  return typeof value === 'string' && (EVENT_KINDS as readonly string[]).includes(value)
}

export function createEvent<K extends EventKind>(
  kind: K,
  payload: EventPayloads[K],
  options: CreateEventOptions,
): CellarEvent<K> {
  return {
    v: EVENT_SCHEMA_VERSION,
    id: options.id ?? crypto.randomUUID(),
    seq: options.seq,
    ts: (options.now ?? new Date()).toISOString(),
    kind,
    payload,
  }
}

export function serializeEvent(event: CellarEvent): string {
  return JSON.stringify(event)
}

export type ParseResult =
  | { ok: true; event: AnyCellarEvent }
  | { ok: false; error: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isString(value: unknown): value is string {
  return typeof value === 'string'
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isStepStatus(value: unknown): value is StepStatus {
  return typeof value === 'string' && (STEP_STATUSES as readonly string[]).includes(value)
}

/**
 * Validates the payload for one event kind. Returns an error message or null.
 * Validation is structural; the API owns the state machine behind statuses.
 */
export function validatePayload(kind: EventKind, payload: unknown): string | null {
  if (!isRecord(payload)) return 'payload must be an object'
  const needString = (key: string): string | null =>
    isString(payload[key]) ? null : `payload.${key} must be a string`
  const needEnum = (key: string, allowed: readonly string[]): string | null =>
    isString(payload[key]) && allowed.includes(payload[key] as string)
      ? null
      : `payload.${key} must be one of ${allowed.join(', ')}`
  const optionalString = (key: string): string | null =>
    payload[key] === undefined || isString(payload[key]) ? null : `payload.${key} must be a string`

  switch (kind) {
    case 'task.created':
      return needString('taskId') ?? needString('prompt')
    case 'task.status': {
      const bad = needString('taskId') ?? needEnum('status', TASK_STATUSES) ?? optionalString('detail')
      if (bad) return bad
      if (payload.queuePosition !== undefined && !isFiniteNumber(payload.queuePosition)) {
        return 'payload.queuePosition must be a number'
      }
      return null
    }
    case 'task.token':
      return needString('taskId') ?? needString('messageId') ?? needString('text')
    case 'task.reasoning':
      return needString('taskId') ?? needString('messageId') ?? needString('text')
    case 'task.reasoning_end':
      return needString('taskId') ?? needString('messageId') ?? (isFiniteNumber(payload.durationMs) ? null : 'payload.durationMs must be a number')
    case 'task.failed': {
      const bad = needString('taskId') ?? needString('message') ?? needEnum('category', ERROR_CATEGORIES)
      return bad
    }
    case 'task.finished': {
      const usage = payload.usage
      if (!isRecord(usage)) return 'payload.usage must be an object'
      if (!isFiniteNumber(usage.inputTokens)) return 'payload.usage.inputTokens must be a number'
      if (!isFiniteNumber(usage.outputTokens)) return 'payload.usage.outputTokens must be a number'
      return needString('taskId')
    }
    case 'plan.updated': {
      if (!Array.isArray(payload.steps)) return 'payload.steps must be an array'
      for (const step of payload.steps) {
        if (!isRecord(step)) return 'each step must be an object'
        if (!isString(step.id) || !isString(step.title) || !isStepStatus(step.status)) {
          return 'each step needs id, title and a known status'
        }
      }
      return needString('taskId')
    }
    case 'step.started':
      return needString('taskId') ?? needString('stepId') ?? needString('title')
    case 'step.finished':
      return needString('taskId') ?? needString('stepId') ?? needEnum('status', ['done', 'skipped']) ?? optionalString('summary')
    case 'message.user': {
      if (payload.attachments !== undefined) {
        if (!Array.isArray(payload.attachments) || payload.attachments.some((item) => !isString(item))) {
          return 'payload.attachments must be an array of strings'
        }
      }
      if (payload.senderId !== undefined && typeof payload.senderId !== 'string') return 'payload.senderId must be a string'
      return needString('taskId') ?? needString('messageId') ?? needString('text')
    }
    case 'message.assistant':
      return needString('taskId') ?? needString('messageId') ?? needEnum('state', ['start', 'end'])
    case 'tool.call': {
      if (!isRecord(payload.args)) return 'payload.args must be an object'
      return needString('taskId') ?? needString('callId') ?? needString('name')
    }
    case 'tool.result': {
      if (typeof payload.ok !== 'boolean') return 'payload.ok must be a boolean'
      return needString('taskId') ?? needString('callId')
        ?? (payload.category === undefined ? null : needEnum('category', ERROR_CATEGORIES))
    }
    case 'terminal.output':
      return needString('taskId') ?? needString('callId') ?? needEnum('stream', ['stdout', 'stderr']) ?? needString('chunk')
    case 'browser.frame':
      return needString('taskId') ?? needString('mime') ?? needString('data') ?? optionalString('url')
    case 'browser.takeover': {
      const bad = needString('taskId') ?? needEnum('state', ['start', 'end']) ?? needString('by')
      if (bad) return bad
      return payload.durationMs === undefined || isFiniteNumber(payload.durationMs) ? null : 'payload.durationMs must be a number'
    }
    case 'file.changed':
      return needString('taskId') ?? needString('path') ?? needEnum('action', ['created', 'written', 'deleted', 'renamed'])
    case 'ask.user': {
      if (payload.options !== undefined && (!Array.isArray(payload.options) || !payload.options.every(isString))) {
        return 'payload.options must be an array of strings'
      }
      return needString('taskId') ?? needString('questionId') ?? needString('question')
    }
    case 'deliverable.created': {
      if (!isFiniteNumber(payload.size)) return 'payload.size must be a number'
      return needString('taskId') ?? needString('deliverableId') ?? needString('name') ?? needString('path') ?? needString('mime')
    }
    case 'preview.ready':
      if (!isFiniteNumber(payload.expiresAt)) return 'payload.expiresAt must be a number'
      return needString('taskId') ?? needString('url') ?? needString('path')
    case 'sandbox.claim':
      return needString('taskId') ?? needEnum('tier', SANDBOX_TIERS) ?? needString('purpose')
    case 'sandbox.ready':
      if (!isFiniteNumber(payload.createMs)) return 'payload.createMs must be a number'
      return needString('taskId') ?? needEnum('tier', SANDBOX_TIERS) ?? needString('sandboxId')
    case 'sandbox.release':
      return needString('taskId') ?? needEnum('tier', SANDBOX_TIERS) ?? needString('sandboxId') ?? needEnum('reason', SANDBOX_RELEASE_REASONS)
    case 'log':
      if (!LOG_LEVELS.includes(payload.level as LogLevel)) return 'payload.level must be a known log level'
      return needString('message')
    case 'task.notice':
      return needString('taskId') ?? needString('text') ?? optionalString('refTaskId')
    case 'round.started':
      return needString('taskId') ?? needString('roundId')
    case 'round.finished': {
      const badStatus = needEnum('status', ['done', 'failed', 'cancelled'])
      if (badStatus) return badStatus
      if (!isFiniteNumber(payload.tools) || !isFiniteNumber(payload.durationMs) || typeof payload.ok !== 'boolean') {
        return 'payload needs numeric tools, durationMs and boolean ok'
      }
      return needString('taskId') ?? needString('roundId') ?? optionalString('error') ?? (payload.category === undefined ? null : needEnum('category', ROUND_ERROR_CATEGORIES))
    }
    case 'message.to_main':
      return needString('taskId') ?? needString('roundId')
    case 'message.bubble': {
      const bad = needString('taskId') ?? needString('roundId') ?? needString('messageId') ?? needEnum('type', BUBBLE_TYPES)
      if (bad) return bad
      if (payload.deliverableSize !== undefined && typeof payload.deliverableSize !== 'number') return 'payload.deliverableSize must be a number'
      if (payload.deliverableMime !== undefined && typeof payload.deliverableMime !== 'string') return 'payload.deliverableMime must be a string'
      return optionalString('text') ?? optionalString('deliverableId') ?? optionalString('pageId') ?? optionalString('filePath') ?? optionalString('questionId')
    }
    case 'message.seen':
      return needString('taskId') ?? needString('messageId') ?? needString('agentId')
    case 'chat.typing':
      return needString('taskId') ?? needString('userId') ?? (typeof payload.hasText === 'boolean' ? null : 'payload.hasText must be a boolean')
    case 'agent.state': {
      const bad = needEnum('state', AGENT_STATES) ?? needString('since') ?? optionalString('roundId')
      if (bad) return bad
      if (payload.tool !== undefined && !(AGENT_TOOL_KINDS as readonly string[]).includes(payload.tool as string)) {
        return `payload.tool must be one of ${AGENT_TOOL_KINDS.join(', ')}`
      }
      if (payload.target !== undefined) {
        if (!isRecord(payload.target)) return 'payload.target must be an object'
        if (!['domain', 'file', 'connector'].includes(payload.target.kind as string)) return 'payload.target.kind must be domain, file or connector'
        if (payload.target.kind === 'domain') return isString(payload.target.value) ? null : 'payload.target.value must be a string'
        return isString(payload.target.name) ? null : 'payload.target.name must be a string'
      }
      return null
    }
    case 'agent.reaction':
      return needEnum('reaction', AGENT_REACTIONS) ?? needString('since') ?? optionalString('roundId')
    case 'pet.clip':
      return needString('petId') ?? needString('clip') ?? needEnum('mode', ['loop', 'once']) ?? needString('since') ?? optionalString('roundId')
    case 'server.draining':
      return isFiniteNumber(payload.at) ? null : 'payload.at must be a number'
    case 'cobuild.claim':
      return needString('buildId') ?? needString('cardId') ?? needString('claimId') ?? needString('userId') ?? needString('agentName') ?? optionalString('petId')
    case 'cobuild.release':
      return needString('buildId') ?? needString('cardId') ?? needString('claimId') ?? needString('userId') ?? needEnum('reason', COBUILD_RELEASE_REASONS)
    case 'cobuild.submit':
      return needString('buildId') ?? needString('submissionId') ?? needString('cardId') ?? needString('userId')
    case 'cobuild.check': {
      const bad = needString('buildId') ?? needString('submissionId') ?? needString('step') ?? needEnum('status', ['running', 'pass', 'fail']) ?? optionalString('detail')
      if (bad) return bad
      return payload.ms === undefined || isFiniteNumber(payload.ms) ? null : 'payload.ms must be a number'
    }
    case 'cobuild.preview':
      return needString('buildId') ?? needString('submissionId') ?? needString('url') ?? needString('key') ?? (isFiniteNumber(payload.expiresAt) ? null : 'payload.expiresAt must be a number')
    case 'cobuild.review':
      return needString('buildId') ?? needString('submissionId') ?? needEnum('decision', ['merge', 'reject', 'vote']) ?? optionalString('reason')
    case 'cobuild.merge':
      return needString('buildId') ?? needString('submissionId') ?? needString('mergeId') ?? needString('userId') ?? needString('agentName') ?? optionalString('petId') ?? needString('summary') ?? needString('pageId') ?? needString('url') ?? (isFiniteNumber(payload.pageVersion) ? null : 'payload.pageVersion must be a number')
    case 'cobuild.rollback':
      return needString('buildId') ?? needString('mergeId') ?? (isFiniteNumber(payload.pageVersion) ? null : 'payload.pageVersion must be a number')
    case 'cobuild.vote': {
      const bad = needString('buildId') ?? needString('voteId') ?? needEnum('status', ['open', 'closed']) ?? optionalString('winnerOptionId')
      if (bad) return bad
      return payload.closesAt === undefined || isFiniteNumber(payload.closesAt) ? null : 'payload.closesAt must be a number'
    }
    case 'cobuild.health':
      return needString('buildId') ?? (isFiniteNumber(payload.progress) ? null : 'payload.progress must be a number') ?? (isFiniteNumber(payload.goal) ? null : 'payload.goal must be a number')
    case 'cobuild.card': {
      const bad = needString('buildId') ?? needString('cardId') ?? needString('status')
      if (bad) return bad
      return payload.likes === undefined || isFiniteNumber(payload.likes) ? null : 'payload.likes must be a number'
    }
    case 'cobuild.card_update':
      return needString('buildId') ?? (isFiniteNumber(payload.version) ? null : 'payload.version must be a number') ?? (isFiniteNumber(payload.chars) ? null : 'payload.chars must be a number')
    case 'cobuild.hall':
      return needString('buildId') ?? needString('summary')
    case 'cobuild.title':
      return needString('buildId') ?? needString('userId') ?? needString('submissionId') ?? needEnum('title', COBUILD_TITLES)
    case 'cobuild.report':
      return needString('buildId') ?? needString('reportId') ?? needEnum('kind', ['battle', 'stage'])
    case 'cobuild.model_use':
      return needString('buildId') ?? needString('taskId') ?? needEnum('role', COBUILD_ROLES) ?? needString('providerName') ?? needString('model')
    case 'cobuild.abuse':
      return needString('buildId') ?? needString('submissionId') ?? needEnum('status', ['reported', 'reverted', 'cleared'])
  }
}

/** Parses one wire message (JSON string or already-decoded value). */
export function parseEvent(input: unknown): ParseResult {
  let value = input
  if (isString(input)) {
    try {
      value = JSON.parse(input)
    } catch {
      return { ok: false, error: 'not valid JSON' }
    }
  }
  if (!isRecord(value)) return { ok: false, error: 'event must be an object' }
  if (value.v !== EVENT_SCHEMA_VERSION) return { ok: false, error: 'unsupported schema version' }
  if (!isString(value.id) || value.id.length === 0) return { ok: false, error: 'id must be a non-empty string' }
  if (!isFiniteNumber(value.seq) || value.seq < 0) return { ok: false, error: 'seq must be a non-negative number' }
  if (!isString(value.ts) || Number.isNaN(Date.parse(value.ts))) return { ok: false, error: 'ts must be an ISO timestamp' }
  if (!isEventKind(value.kind)) return { ok: false, error: 'unknown kind' }

  const payloadError = validatePayload(value.kind, value.payload)
  if (payloadError) return { ok: false, error: payloadError }

  return {
    ok: true,
    event: {
      v: EVENT_SCHEMA_VERSION,
      id: value.id,
      seq: value.seq,
      ts: value.ts,
      kind: value.kind,
      payload: value.payload,
    } as AnyCellarEvent,
  }
}

/** One-line human summary; used by logs and the admin event list. */
export function summarizeEvent(event: AnyCellarEvent): string {
  const { kind, payload } = event
  switch (kind) {
    case 'task.created':
      return `task ${payload.taskId} created`
    case 'task.status':
      return `task ${payload.taskId} → ${payload.status}${payload.queuePosition ? ` (#${payload.queuePosition})` : ''}`
    case 'task.token':
      return payload.text
    case 'task.reasoning':
      return payload.text
    case 'task.reasoning_end':
      return `task ${payload.taskId} reasoned ${payload.durationMs} ms`
    case 'task.finished':
      return `task ${payload.taskId} finished (${payload.usage.outputTokens} tokens out)`
    case 'task.failed':
      return `task ${payload.taskId} failed (${payload.category}): ${payload.message}`
    case 'plan.updated':
      return `plan: ${payload.steps.map((step) => `${step.status}:${step.title}`).join(' | ')}`
    case 'step.started':
      return `step ${payload.title} started`
    case 'step.finished':
      return `step ${payload.stepId} ${payload.status}${payload.summary ? `: ${payload.summary}` : ''}`
    case 'message.user':
      return `user: ${payload.text}`
    case 'message.assistant':
      return `assistant ${payload.state}`
    case 'tool.call':
      return `→ ${payload.name}(${Object.keys(payload.args).join(', ')})`
    case 'tool.result':
      return payload.ok ? `← ${payload.callId} ok` : `← ${payload.callId} error: ${payload.error ?? 'unknown'}`
    case 'terminal.output':
      return `${payload.stream}: ${payload.chunk}`
    case 'browser.frame':
      return `browser frame ${payload.url ?? ''}`
    case 'browser.takeover':
      return payload.state === 'start' ? `${payload.by} 接管了浏览器` : `${payload.by} 交还了浏览器（${Math.round((payload.durationMs ?? 0) / 1000)} 秒）`
    case 'file.changed':
      return `file ${payload.action}: ${payload.path}`
    case 'ask.user':
      return `ask user: ${payload.question}`
    case 'deliverable.created':
      return `deliverable ${payload.name} (${payload.size} bytes)`
    case 'preview.ready':
      return `preview ${payload.path} ready until ${payload.expiresAt}`
    case 'sandbox.claim':
      return `sandbox claim ${payload.tier} (${payload.purpose})`
    case 'sandbox.ready':
      return `sandbox ${payload.sandboxId} ready in ${payload.createMs.toFixed(1)}ms`
    case 'sandbox.release':
      return `sandbox ${payload.sandboxId} released (${payload.reason})`
    case 'task.notice':
      return `notice: ${payload.text}`
    case 'round.started':
      return `round ${payload.roundId} started`
    case 'round.finished':
      return `round ${payload.roundId} ${payload.ok ? 'done' : 'failed'} (${payload.tools} tools, ${payload.durationMs} ms)`
    case 'message.to_main':
      return `reply in round ${payload.roundId} sent to main`
    case 'message.bubble':
      return `${payload.type} bubble ${payload.messageId}${payload.text ? `: ${payload.text}` : ''}`
    case 'message.seen':
      return `message ${payload.messageId} seen by ${payload.agentId}`
    case 'chat.typing':
      return `typing ${payload.userId}: ${payload.hasText ? 'yes' : 'no'}`
    case 'agent.state':
      return `agent ${payload.state}${payload.tool ? ` (${payload.tool}${payload.target ? `:${payload.target.kind === 'domain' ? payload.target.value : payload.target.name}` : ''})` : ''}`
    case 'agent.reaction':
      return `agent reaction ${payload.reaction}`
    case 'pet.clip':
      return `pet ${payload.petId} clip ${payload.clip} (${payload.mode})`
    case 'server.draining':
      return 'server draining'
    case 'cobuild.claim':
      return `cobuild ${payload.buildId}: ${payload.agentName} claimed ${payload.cardId}`
    case 'cobuild.release':
      return `cobuild ${payload.buildId}: card ${payload.cardId} released (${payload.reason})`
    case 'cobuild.submit':
      return `cobuild ${payload.buildId}: submission ${payload.submissionId}`
    case 'cobuild.check':
      return `cobuild check ${payload.step}: ${payload.status}${payload.detail ? ` (${payload.detail})` : ''}`
    case 'cobuild.preview':
      return `cobuild preview ${payload.url}`
    case 'cobuild.review':
      return `cobuild review ${payload.submissionId}: ${payload.decision}${payload.reason ? ` - ${payload.reason}` : ''}`
    case 'cobuild.merge':
      return `cobuild ${payload.buildId}: merged ${payload.submissionId} as page v${payload.pageVersion}`
    case 'cobuild.rollback':
      return `cobuild ${payload.buildId}: rolled back ${payload.mergeId} to page v${payload.pageVersion}`
    case 'cobuild.vote':
      return `cobuild vote ${payload.voteId} ${payload.status}`
    case 'cobuild.health':
      return `cobuild ${payload.buildId}: ${payload.progress}/${payload.goal}`
    case 'cobuild.card':
      return `cobuild card ${payload.cardId} ${payload.status}${payload.likes === undefined ? '' : ` (${payload.likes} likes)`}`
    case 'cobuild.card_update':
      return `cobuild card v${payload.version} (${payload.chars} chars)`
    case 'cobuild.hall':
      return `cobuild hall: ${payload.summary}`
    case 'cobuild.title':
      return `cobuild title ${payload.title} for ${payload.userId}`
    case 'cobuild.report':
      return `cobuild ${payload.kind} report ${payload.reportId}`
    case 'cobuild.model_use':
      return `cobuild model ${payload.role}: ${payload.providerName}/${payload.model}`
    case 'cobuild.abuse':
      return `cobuild abuse ${payload.submissionId}: ${payload.status}`
    case 'log':
      return `[${payload.level}] ${payload.message}`
  }
}
