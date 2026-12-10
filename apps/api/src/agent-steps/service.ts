import { randomUUID } from 'node:crypto'

import { toolText, type ActivityStep, type AgentStepDetailFile, type AgentStepDetailSearch, type AgentStepKind, type AgentStepStatus, type AgentStepTarget, type EventKind, type EventPayloads } from '@cellar/shared'

import { redactData, sanitizeTail, sanitizeText } from '../connectors/redact.js'
import type { Db, RoundStepRow } from '../db.js'

const FILE_READ: Record<string, true> = { 'file_read': true, 'file_list': true, 'file_search': true, read_help: true }
const FILE_WRITE: Record<string, true> = { 'file_write': true, 'file_edit': true, 'file_mkdir': true, 'file_move': true, 'file_delete': true, deliver: true, 'preview_new': true, 'preview_update': true }
const MAX_STEPS = 40
const MAX_DETAIL_BYTES = 2_048

export interface ConnectorMeta {
  name: string
  skill: boolean
}

function domainOf(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  try {
    const url = new URL(raw)
    return url.hostname
  } catch {
    return undefined
  }
}

function cleanUrl(raw: string): string {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return raw.replace(/[?#].*$/, '')
    return `${url.origin}${url.pathname}`
  } catch {
    return raw.replace(/[?#].*$/, '')
  }
}

/** A workspace path with no host prefix; the basename survives a bare name. */
function fileOf(raw: unknown, needles: string[]): { name: string; path: string } | undefined {
  if (typeof raw !== 'string' || raw === '') return undefined
  const clean = sanitizeText(raw, needles, 200).replace(/^[A-Za-z]:?[\\/]+/, '').replace(/^[\\/]+/, '')
  const name = clean.split(/[/\\]/).filter(Boolean).at(-1)?.slice(0, 120)
  if (!name) return undefined
  return { path: clean, name }
}

export function classify(name: string, connector?: ConnectorMeta, mutating?: boolean): { kind: AgentStepKind; title: string } {
  const title = toolText(name).running
  if (name.startsWith('connector_') && connector) return { kind: connector.skill ? 'skill' : 'connector', title: mutating ? '在写入' : '在读取' }
  if (name === 'web_search') return { kind: 'search', title }
  if (name === 'web_fetch') return { kind: 'browse', title }
  if (name.startsWith('browser_')) return { kind: 'browse', title }
  if (FILE_READ[name] === true) return { kind: 'file-read', title }
  if (FILE_WRITE[name] === true) return { kind: 'file-write', title }
  if (name === 'image_generate') return { kind: 'image', title }
  if (name === 'shell_run') return { kind: 'code', title }
  if (name === 'python_run') return { kind: 'code', title }
  if (name === 'env_request_resources') return { kind: 'code', title }
  if (name === 'ask_user') return { kind: 'ask', title }
  if (name === 'task_dispatch' || name === 'schedule_create') return { kind: 'subtask', title }
  if (name === 'plan_update') return { kind: 'plan', title }
  if (name === 'task_finish') return { kind: 'other', title }
  return { kind: 'other', title }
}

export function stepVisibleTo(userId: string, ownerUserId: string): boolean {
  return userId === 'ops' || userId === ownerUserId
}

export class AgentSteps {
  readonly #db: Db
  readonly #emit: (taskId: string, step: ActivityStep) => Promise<unknown>
  readonly #needles: (userId: string, connectorId?: string) => string[]
  readonly #connector: (userId: string, connectorId: string) => ConnectorMeta | undefined
  /** `${roundId}:${callId}` → step row id; callIds repeat across rounds. */
  readonly #steps = new Map<string, string>()
  readonly #args = new Map<string, Record<string, unknown>>()
  readonly #mutating = new Map<string, boolean>()
  readonly #talks = new Map<string, string>()
  readonly #names = new Map<string, string>()
  readonly #asks = new Map<string, string>()
  readonly #images = new Map<string, string>()

  constructor(deps: {
    db: Db
    emit: (taskId: string, step: ActivityStep) => Promise<unknown>
    needles?: (userId: string, connectorId?: string) => string[]
    connector?: (userId: string, connectorId: string) => ConnectorMeta | undefined
  }) {
    this.#db = deps.db
    this.#emit = deps.emit
    this.#needles = deps.needles ?? (() => [])
    this.#connector = deps.connector ?? (() => undefined)
  }

  /** Called from the task event fan-out; never from its own event. */
  note(taskId: string, roundId: string | null, owner: string, kind: EventKind, payload: EventPayloads[EventKind]): void {
    if (!roundId || kind === 'activity.step') return
    if (kind === 'tool.call') {
      const call = payload as EventPayloads['tool.call']
      if (call.name === 'task_finish') return
      const seq = this.#db.stepCount(roundId)
      if (seq >= MAX_STEPS) {
        this.#overflow(roundId, taskId)
        return
      }
      const needles = this.#needles(owner, call.connectorId)
      const meta = call.connectorId ? this.#connector(owner, call.connectorId) : undefined
      const mapped = classify(call.name, meta, call.mutating)
      const id = randomUUID()
      const target = this.#target(call.name, call.args, call.connectorId, meta, call.mutating, needles)
      const detail = this.#callDetail(call.name, call.args, needles)
      const step = this.#db.addRoundStep({ id, callId: call.callId, roundId, taskId, ownerUserId: owner, seq, kind: mapped.kind, title: this.#title(mapped.title, call.name, call.args, meta, needles), targetJson: target ? JSON.stringify(target) : null, startedAt: Date.now() })
      if (detail) this.#db.updateRoundStep(id, { detail: this.#detailJson(detail) })
      this.#steps.set(`${roundId}:${call.callId}`, id)
      this.#args.set(`${roundId}:${call.callId}`, call.args)
      this.#mutating.set(`${roundId}:${call.callId}`, call.mutating === true)
      this.#names.set(`${roundId}:${call.callId}`, call.name)
      if (call.name === 'ask_user') this.#asks.set(`${taskId}:${roundId}`, call.callId)
      if (call.name === 'image_generate') this.#images.set(`${taskId}:${roundId}`, call.callId)
      void this.#publish(taskId, this.#db.roundStep(taskId, id)!)
      return
    }
    if (kind === 'tool.result') {
      const result = payload as EventPayloads['tool.result']
      const round = result.roundId ?? roundId
      const step = this.#step(taskId, round, result.callId)
      if (!step) return
      const name = this.#names.get(`${round}:${result.callId}`) ?? ''
      const ended = Date.now()
      const duration = Math.max(0, ended - step.started_at)
      const needles = this.#needles(owner, result.connectorId)
      const meta = result.connectorId ? this.#connector(owner, result.connectorId) : undefined
      if (!result.ok) {
        this.#db.updateRoundStep(step.id, {
          status: 'failed',
          ended_at: ended,
          duration_ms: duration,
          error: sanitizeText(result.error ?? '出了点问题', needles, 300),
          error_code: result.category ?? 'tool_failed',

        })
        if (name === 'shell_run' || name === 'python_run') this.#mergeCodeTail(step, needles)
      } else {
        // ask waits for the user; image waits for the generator.
        const pending = name === 'ask_user' || name === 'image_generate'
        const detail = pending ? undefined : this.#resultDetail(name, result.result, needles, `${round}:${result.callId}`, step.kind as AgentStepKind, meta, this.#args.get(`${round}:${result.callId}`) ?? {}, this.#mutating.get(`${round}:${result.callId}`) === true, (JSON.parse(step.detail ?? '{}') as { summary?: string }).summary ?? '')
        this.#db.updateRoundStep(step.id, {
          ...(pending ? {} : { status: 'done' as const, ended_at: ended, duration_ms: duration }),
          ...(detail ? { detail: this.#detailJson(detail) } : {}),
          ...(name === 'web_search' && detail ? { title: step.title.replace(toolText(name).running, toolText(name).done), target_json: JSON.stringify({ kind: 'count', value: Number((detail as { total?: number }).total ?? 0), unit: 'hits' }) } : {}),
          ...(name === 'web_fetch' ? { title: step.title.replace(toolText(name).running, toolText(name).done) } : {}),
        })
      }
      this.#cleanup(`${round}:${result.callId}`)
      void this.#publish(taskId, this.#db.roundStep(taskId, step.id)!)
      return
    }
    if (kind === 'terminal.output') {
      const chunk = payload as EventPayloads['terminal.output']
      const key = `${chunk.roundId ?? roundId}:${chunk.callId}`
      const text = (this.#talks.get(key) ?? '') + chunk.chunk
      this.#talks.set(key, text.length > 8_000 ? text.slice(-8_000) : text)
      return
    }
    if (kind === 'ask.user') {
      const ask = payload as EventPayloads['ask.user']
      const callId = this.#asks.get(`${taskId}:${roundId}`)
      const step = callId ? this.#step(taskId, roundId, callId) : undefined
      if (!step) return
      const needles = this.#needles(owner)
      this.#db.updateRoundStep(step.id, {
        status: 'waiting',
        detail: this.#detailJson({ question: sanitizeText(ask.question, needles, 300), options: (ask.options ?? []).slice(0, 4).map((option) => sanitizeText(option, needles, 80)) }),
      })
      void this.#publish(taskId, this.#db.roundStep(taskId, step.id)!)
      return
    }
    if (kind === 'image.pending' || kind === 'image.progress' || kind === 'image.ready' || kind === 'image.failed') {
      const event = payload as EventPayloads['image.pending'] & Partial<EventPayloads['image.ready'] & EventPayloads['image.failed']>
      const callId = this.#images.get(`${taskId}:${roundId}`)
      const step = callId ? this.#step(taskId, roundId, callId) : undefined
      if (!step) return
      const needles = this.#needles(owner)
      const now = Date.now()
      if (kind === 'image.failed') {
        this.#db.updateRoundStep(step.id, { status: 'failed', ended_at: now, error: sanitizeText(String(event.message ?? '没画成'), needles, 300), error_code: event.category })
      } else if (kind === 'image.ready') {
        const previous = step.detail ? (JSON.parse(step.detail) as { deliverableIds?: string[]; prompt?: string }) : {}
        const ids = [...(previous.deliverableIds ?? []), event.deliverableId]
        const last = (event.index ?? 0) + 1 >= event.count
        this.#db.updateRoundStep(step.id, {
          ...(last ? { status: 'done' as const, ended_at: now, duration_ms: now - step.started_at } : {}),
          detail: this.#detailJson({ prompt: previous.prompt ?? '', count: event.count, deliverableIds: ids, failed: 0 }),
        })
      } else {
        const previous = step.detail ? (JSON.parse(step.detail) as { prompt?: string; deliverableIds?: string[]; failed?: number }) : {}
        this.#db.updateRoundStep(step.id, {
          ...(kind === 'image.pending' ? { title: `在画 ${sanitizeText(event.prompt, needles, 24)}` } : {}),
          detail: this.#detailJson({ prompt: sanitizeText(event.prompt ?? previous.prompt ?? '', needles, 200), count: event.count, deliverableIds: previous.deliverableIds ?? [], failed: previous.failed ?? 0 }),
        })
      }
      if (kind === 'image.ready' || kind === 'image.failed') this.#cleanup(`${roundId}:${callId}`)
      void this.#publish(taskId, this.#db.roundStep(taskId, step.id)!)
    }
  }

  /** Stop or death: running steps never pretend to be done. */
  settleRound(roundId: string, taskId: string, status: 'done' | 'failed' | 'cancelled'): void {
    for (const step of this.#db.roundSteps(roundId)) {
      if (step.status !== 'running') continue
      // generate returns before the image does; keep it running on a normal finish.
      if (status === 'done' && step.kind === 'image') continue
      const next: AgentStepStatus = status === 'cancelled' ? 'stopped' : 'unknown'
      const now = Date.now()
      this.#db.updateRoundStep(step.id, { status: next, ended_at: now, duration_ms: Math.max(0, now - step.started_at) })
      void this.#publish(taskId, this.#db.roundStep(taskId, step.id)!)
    }
    this.#db.pruneStepDetails(taskId)
  }

  list(_taskId: string, roundId: string): ActivityStep[] {
    return this.#db.roundSteps(roundId).map((row) => this.#wire(row))
  }

  counts(roundIds: string[]): Map<string, number> {
    return this.#db.stepCounts(roundIds)
  }

  wire(taskId: string, stepId: string): ActivityStep | undefined {
    const row = this.#db.roundStep(taskId, stepId)
    return row ? this.#wire(row) : undefined
  }

  #wire(row: RoundStepRow): ActivityStep {
    return {
      id: row.id,
      roundId: row.round_id,
      ownerUserId: row.owner_user_id,
      seq: row.seq,
      kind: row.kind as AgentStepKind,
      status: row.status as AgentStepStatus,
      title: row.title,
      target: row.target_json ? (JSON.parse(row.target_json) as AgentStepTarget) : null,
      startedAt: new Date(row.started_at).toISOString(),
      endedAt: row.ended_at === null ? null : new Date(row.ended_at).toISOString(),
      durationMs: row.duration_ms,
      error: row.error,
      errorCode: row.error_code,
      detail: row.detail ? JSON.parse(row.detail) : null,
      note: row.note,
    }
  }

  #step(taskId: string, roundId: string, callId: string): RoundStepRow | undefined {
    const id = this.#steps.get(`${roundId}:${callId}`)
    return id ? this.#db.roundStep(taskId, id) : this.#db.roundStepByCall(roundId, callId)
  }

  #cleanup(key: string): void {
    this.#steps.delete(key)
    this.#names.delete(key)
    this.#talks.delete(key)
    this.#args.delete(key)
    this.#mutating.delete(key)
  }

  #overflow(roundId: string, taskId: string): void {
    const last = this.#db.roundSteps(roundId).at(-1)
    if (!last) return
    const previous = Number(/还有 (\d+) 步/.exec(last.note ?? '')?.[1] ?? 0)
    const hidden = previous + 1
    this.#db.updateRoundStep(last.id, { note: `还有 ${hidden} 步没记下` })
    void this.#publish(taskId, this.#db.roundStep(taskId, last.id)!)
  }

  async #publish(taskId: string, row: RoundStepRow): Promise<void> {
    await this.#emit(taskId, this.#wire(row)).catch(() => undefined)
  }

  #detailJson(value: unknown): string {
    const detail = value as Record<string, unknown>
    let json = JSON.stringify(detail)
    if (Buffer.byteLength(json, 'utf8') <= MAX_DETAIL_BYTES) return json
    if (typeof detail.tail === 'string') {
      const original = detail.tail
      let low = 0
      let high = original.length
      while (low < high) {
        const mid = Math.ceil((low + high) / 2)
        detail.tail = original.slice(0, mid)
        if (Buffer.byteLength(JSON.stringify(detail), 'utf8') <= MAX_DETAIL_BYTES) low = mid
        else high = mid - 1
      }
      detail.tail = original.slice(0, low)
      detail.truncated = true
      json = JSON.stringify(detail)
    }
    while (Buffer.byteLength(json, 'utf8') > MAX_DETAIL_BYTES && Array.isArray(detail.hits) && detail.hits.length > 0) {
      detail.hits.pop()
      json = JSON.stringify(detail)
    }
    if (Buffer.byteLength(json, 'utf8') <= MAX_DETAIL_BYTES) return json
    const text = trimBytes(String(detail.result ?? JSON.stringify(detail)), MAX_DETAIL_BYTES - 40)
    return JSON.stringify({ result: text, truncated: true })
  }

  #title(base: string, name: string, args: Record<string, unknown>, meta: ConnectorMeta | undefined, needles: string[]): string {
    const query = typeof args.query === 'string' ? sanitizeText(args.query, needles, 40) : ''
    if (name === 'web_search') return `${base} ${query}`.trim()
    if (meta) return `${base} ${sanitizeText(meta.name, needles, 40)}`
    const file = fileOf(args.path, needles)
    if (file) return `${base} ${sanitizeText(file.name, needles, 60)}`
    const domain = domainOf(args.url)
    if (domain) return `${base} ${domain}`
    if (name === 'image_generate' && typeof args.prompt === 'string') return `${base} ${sanitizeShort(args.prompt, needles)}`
    if (name === 'task_dispatch' && typeof args.title === 'string') return `派了：${sanitizeText(args.title, needles, 40)}`
    return base
  }

  #target(name: string, args: Record<string, unknown>, connectorId: string | undefined, meta: ConnectorMeta | undefined, mutating: boolean | undefined, needles: string[]): AgentStepTarget | null {
    const domain = domainOf(args.url)
    if (domain) return { kind: 'domain', value: domain }
    const file = fileOf(args.path ?? args.file ?? args.name, needles)
    if (file && (FILE_READ[name] === true || FILE_WRITE[name] === true)) return { kind: 'file', name: file.name, path: file.path.slice(0, 200) }
    if (connectorId && meta) return { kind: 'connector', id: connectorId, name: sanitizeText(meta.name, needles, 40), readOnly: mutating !== true }
    return null
  }

  #callDetail(name: string, args: Record<string, unknown>, needles: string[]): unknown {
    if (name === 'web_search') return { query: sanitizeText(String(args.query ?? ''), needles, 100), total: 0, hits: [] } satisfies AgentStepDetailSearch
    const file = fileOf(args.path, needles)
    if (file && (FILE_READ[name] === true || FILE_WRITE[name] === true)) {
      return { name: file.name, path: file.path, size: null, action: FILE_READ[name] === true ? 'read' : 'write' } satisfies AgentStepDetailFile
    }
    if (name === 'shell_run' || name === 'python_run') {
      const summary = sanitizeText(String(args.command ?? args.code ?? '').split('\n')[0] ?? '', needles, 160)
      return { language: name === 'shell_run' ? 'shell' : 'python', summary, tail: '', exitCode: null, truncated: false }
    }
    return undefined
  }

  #resultDetail(name: string, result: unknown, needles: string[], callKey: string, kind: AgentStepKind, meta: ConnectorMeta | undefined, args: Record<string, unknown>, mutating: boolean, summary: string): unknown {
    if (name === 'web_search' && result && typeof result === 'object') {
      const data = result as { query?: unknown; results?: unknown }
      const hits = Array.isArray(data.results) ? data.results.slice(0, 5) : []
      return {
        query: sanitizeText(String(data.query ?? ''), needles, 100),
        total: Array.isArray(data.results) ? data.results.length : hits.length,
        hits: hits.map((hit) => {
          const one = hit as { title?: unknown; url?: unknown }
          const url = String(one.url ?? '')
          return { title: sanitizeText(String(one.title ?? url), needles, 120), url: sanitizeText(cleanUrl(url), needles, 300), site: domainOf(url) ?? '' }
        }),
      } satisfies AgentStepDetailSearch
    }
    if (name === 'web_fetch' && result && typeof result === 'object') {
      const data = result as { url?: unknown; title?: unknown }
      const url = String(data.url ?? '')
      return { pageTitle: sanitizeText(String(data.title ?? url), needles, 160), site: domainOf(url) ?? '', url: sanitizeText(cleanUrl(url), needles, 300) }
    }
    if ((FILE_READ[name] === true || FILE_WRITE[name] === true) && Array.isArray(result)) {
      const file = fileOf(args.path, needles)
      return file ? { name: file.name, path: file.path, size: null, action: 'list' } : null
    }
    if ((FILE_READ[name] === true || FILE_WRITE[name] === true) && result && typeof result === 'object') {
      const data = result as { path?: unknown; bytes?: unknown }
      const file = fileOf(data.path, needles)
      if (file) return { name: file.name, path: file.path, size: typeof data.bytes === 'number' ? data.bytes : null, bytesWritten: typeof data.bytes === 'number' ? data.bytes : undefined, action: name === 'file_read' ? 'read' : 'write' } satisfies AgentStepDetailFile
    }
    if (name === 'shell_run' || name === 'python_run') {
      const data = (result ?? {}) as { exitCode?: unknown; stdout?: unknown; stderr?: unknown }
      const talks = this.#talks.get(callKey) ?? ''
      const output = String(data.stderr || data.stdout || '')
      const tail = sanitizeTail(talks + output, needles, 2_000)
      return { language: name === 'shell_run' ? 'shell' : 'python', summary, tail, exitCode: typeof data.exitCode === 'number' ? data.exitCode : null, truncated: tail.length >= 2_000 }
    }
    if (name === 'task_dispatch' && result && typeof result === 'object') {
      const data = result as { taskId?: unknown; title?: unknown }
      return { taskId: String(data.taskId ?? ''), title: sanitizeText(String(data.title ?? '一件事'), needles, 80), progress: 0, status: 'queued' }
    }
    if (kind === 'connector' || kind === 'skill') {
      const text = typeof result === 'string' ? result : JSON.stringify(redactData(result, needles))
      return { connector: sanitizeText(meta?.name ?? '', needles, 40), readOnly: !mutating, result: sanitizeText(text, needles, 200) }
    }
    const text = typeof result === 'string' ? result : JSON.stringify(redactData(result, needles))
    return { result: sanitizeText(text, needles, 200) }
  }

  #mergeCodeTail(step: RoundStepRow, needles: string[]): void {
    const detail = step.detail ? (JSON.parse(step.detail) as { language: string; summary: string; tail: string; exitCode: number | null; truncated: boolean }) : null
    if (!detail) return
    const tail = sanitizeTail(this.#talks.get(`${step.round_id}:${step.call_id}`) ?? detail.tail, needles, 2_000)
    this.#db.updateRoundStep(step.id, { detail: this.#detailJson({ ...detail, tail, truncated: tail.length >= 2_000 }) })
  }
}

function trimBytes(text: string, max: number): string {
  let out = text
  while (Buffer.byteLength(out, 'utf8') > max && out.length > 0) out = out.slice(0, -Math.max(1, Math.ceil((Buffer.byteLength(out, 'utf8') - max) / 3)))
  return out
}

function sanitizeShort(raw: string, needles: string[]): string {
  return sanitizeText(raw, needles, 24)
}
