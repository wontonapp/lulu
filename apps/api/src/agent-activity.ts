import type { ActivityBatch, ActivityQuota, AgentToolKind, AgentToolTarget, EventKind, EventPayloads } from '@cellar/shared'

import type { Db } from './db.js'

interface Step {
  roundId: string | null
  kind: AgentToolKind
  target: AgentToolTarget | null
  at: string
}

const FILE_TOOLS = new Set(['file_read', 'file_write', 'file_list', 'file_search', 'file_edit', 'file_mkdir', 'file_move', 'file_delete'])

function domainOf(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  try {
    const url = new URL(raw)
    return url.hostname
  } catch {
    return undefined
  }
}

export function toolStep(name: string, args: Record<string, unknown>, connectorId?: string): { kind: AgentToolKind; target: AgentToolTarget | null } {
  if (name.startsWith('browser')) {
    const domain = domainOf(args.url)
    return { kind: 'browser', target: domain ? { kind: 'domain', value: domain } : null }
  }
  if (name === 'web_search') {
    return { kind: 'search', target: null }
  }
  if (name === 'web_fetch') {
    const domain = domainOf(args.url)
    return { kind: 'search', target: domain ? { kind: 'domain', value: domain } : null }
  }
  if (FILE_TOOLS.has(name) || name.startsWith('file_')) {
    const raw = typeof args.path === 'string' ? args.path : typeof args.name === 'string' ? args.name : ''
    // The Agent's own scratch folder: its file names mean nothing to the
    // reader. Folded tool results under .work/context are it rereading the
    // conversation, whatever extension they are stored with.
    const parts = raw.split('/').filter((part) => part && part !== '.')
    const work = parts.indexOf('.work')
    if (work >= 0) return parts[work + 1] === 'context' ? { kind: 'context', target: null } : { kind: 'file', target: null }
    const file = parts.at(-1)
    return { kind: 'file', target: file ? { kind: 'file', name: file.slice(0, 120) } : null }
  }
  if (name === 'terminal' || name === 'env_request_resources' || name.startsWith('sandbox')) {
    return { kind: 'code', target: null }
  }
  if (connectorId) return { kind: 'search', target: { kind: 'connector', name: connectorId.slice(0, 80) } }
  const connector = /^connector_(?:dir_)?([0-9a-f]{8})(?:_|$)/.exec(name)?.[1]
  return connector ? { kind: 'search', target: { kind: 'connector', name: connector.slice(0, 80) } } : { kind: 'search', target: null }
}

/** A bounded in-memory trail of tool steps; raw arguments never leave this class. */
export class AgentActivity {
  readonly #db: Db
  readonly #quota?: import('./quota.js').QuotaService
  readonly #steps = new Map<string, Step[]>()

  constructor(db: Db, quota?: import('./quota.js').QuotaService) {
    this.#db = db
    this.#quota = quota
  }

  note(userId: string, roundId: string | null, kind: EventKind, payload: EventPayloads[EventKind]): void {
    if (kind !== 'tool.call') return
    const call = payload as EventPayloads['tool.call']
    const rows = this.#steps.get(userId) ?? []
    rows.push({ roundId, ...toolStep(call.name, call.args, call.connectorId), at: new Date().toISOString() })
    if (rows.length > 30) rows.splice(0, rows.length - 30)
    this.#steps.set(userId, rows)
  }

  activity(userId: string): { roundId: string | null; steps: Step[]; tasks: { id: string; title: string; status: string; progress: number }[]; batch: ActivityBatch | null; quota: ActivityQuota | null; updatedAt: string } {
    const main = this.#db.mainTask(userId)
    const running = this.#db.raw
      .prepare("SELECT id FROM tasks WHERE user_id = ? AND status IN ('queued', 'running') AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1")
      .get(userId) as { id: string } | undefined
    const mainRound = main ? this.#db.latestRunningRound(main.id) : undefined
    const assist = this.#db.latestAgentRound(userId)
    const round = assist ? { id: assist.id } : mainRound ?? (running ? this.#db.latestRunningRound(running.id) : undefined)
    const steps = (this.#steps.get(userId) ?? []).filter((step) => round !== undefined && step.roundId === round.id)
    const tasks = this.#db.raw
      .prepare("SELECT id, title, status, COALESCE(queue_position, 0) AS progress FROM tasks WHERE user_id = ? AND kind = 'task' AND status IN ('queued', 'running', 'waiting_user') AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 20")
      .all(userId) as unknown as { id: string; title: string; status: string; progress: number }[]
    const latestBatch = this.#db.raw
      .prepare("SELECT batch_id FROM tasks WHERE user_id = ? AND kind = 'task' AND batch_id IS NOT NULL AND status IN ('queued', 'running', 'waiting_user') AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1")
      .get(userId) as { batch_id: string } | undefined
    const cards = latestBatch
      ? (this.#db.raw.prepare('SELECT status FROM tasks WHERE user_id = ? AND batch_id = ? AND deleted_at IS NULL').all(userId, latestBatch.batch_id) as unknown as { status: string }[])
      : []
    const count = (...statuses: string[]): number => cards.filter((card) => statuses.includes(card.status)).length
    const batch: ActivityBatch | null = cards.length > 0 ? { total: cards.length, done: count('done', 'failed', 'cancelled'), working: count('queued', 'running'), waiting: count('waiting_user') } : null
    const zone = this.#db.user(userId)?.pref_timezone || 'Asia/Shanghai'
    const states = this.#quota?.snapshot(userId, zone).checks ?? []
    const recent = this.#db.raw
      .prepare('SELECT r.summary, t.status FROM rounds r JOIN tasks t ON t.id = r.task_id WHERE t.user_id = ? ORDER BY r.started_at DESC LIMIT 1')
      .get(userId) as { summary: string | null; status: string } | undefined
    const pausedByRound = recent?.status === 'failed' && (recent.summary ?? '').includes('"category":"quota_exceeded"')
    const paused = states.find((check) => check.used > check.limit)
    const shown = paused ?? states[0]
    const quota: ActivityQuota | null = shown
      ? { rule: shown.rule.name, period: shown.rule.period, limit: shown.limit, used: shown.used, resetsAt: new Date(shown.resetsAt).toISOString(), paused: pausedByRound || paused !== undefined }
      : null
    return { roundId: round?.id ?? null, steps, tasks, batch, quota, updatedAt: new Date(main?.updated_at ?? Date.now()).toISOString() }
  }
}
