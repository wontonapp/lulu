import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

import type { CardStatus, CardView, SiteActionCard } from '@cellar/shared'

import { HttpError } from '../tasks.js'

interface CardRow {
  id: string
  user_id: string
  task_id: string | null
  kind: string
  title: string
  body: string
  actions: string
  payload: string
  status: CardStatus
  expires_at: number
  created_at: number
  decided_at: number | null
  result: string | null
}

const TTL_MS = 10 * 60_000

export interface SiteActionProposal {
  taskId: string
  roundId?: string
  title: string
  text: string
  method: 'POST' | 'PATCH' | 'DELETE'
  template: string
  path: string
  params: Record<string, string>
  body: unknown
  costCredits: number
}

function view(row: CardRow): CardView | SiteActionCard {
  const base = {
    id: row.id,
    kind: row.kind as CardView['kind'],
    status: row.status,
    title: row.title,
    body: row.body,
    actions: JSON.parse(row.actions) as CardView['actions'],
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
    result: row.result === null ? null : (JSON.parse(row.result) as unknown),
  }
  if (row.kind !== 'site_action') return base
  return { ...base, kind: 'site_action', action: JSON.parse(row.payload) as SiteActionCard['action'] }
}

type CardEmitter = <K extends 'message.bubble' | 'card.updated'>(taskId: string, kind: K, payload: unknown) => Promise<unknown>

export class CardService {
  constructor(private readonly db: DatabaseSync, private readonly mainTask: (userId: string) => { id: string }, private readonly emit: CardEmitter) {}

  propose(ownerId: string, input: SiteActionProposal): SiteActionCard {
    const action = {
      method: input.method,
      template: input.template,
      path: input.path,
      params: input.params,
      body: input.body,
      costCredits: input.costCredits,
      fingerprint: createHash('sha256').update(JSON.stringify([input.method, input.template, input.path, input.params, input.body, input.costCredits])).digest('hex'),
    }
    const now = Date.now()
    const id = randomUUID()
    this.db.exec('BEGIN')
    try {
    this.db.prepare(`INSERT INTO cards (id, user_id, task_id, kind, title, body, actions, payload, expires_at, created_at)
      VALUES (?, ?, ?, 'site_action', ?, ?, ?, ?, ?, ?)`).run(
      id, ownerId, input.taskId, input.title, input.text,
      JSON.stringify([{ key: 'approve', label: '确认', style: 'primary' }, { key: 'reject', label: '取消', style: 'secondary' }]),
      JSON.stringify(action), now + TTL_MS, now,
    )
    const card = view(this.row(id)!) as SiteActionCard
    const pending = this.#publishBubble(ownerId, input, card)
    this.db.exec('COMMIT')
    if (pending) void this.emit(pending.taskId, 'message.bubble', pending.payload as never).catch((failure) => console.error('card bubble', failure))
    this.expire(ownerId, now)
    return card
    } catch (failure) {
      this.db.exec('ROLLBACK')
      throw failure
    }
  }

  list(ownerId: string, taskId: string): CardView[] {
    this.expire(ownerId, Date.now())
    const rows = this.db.prepare('SELECT * FROM cards WHERE user_id = ? AND task_id = ? ORDER BY created_at DESC LIMIT 100').all(ownerId, taskId) as unknown as CardRow[]
    return rows.map(view)
  }

  get(ownerId: string, id: string): SiteActionCard {
    this.expireAll(ownerId)
    const row = this.row(id)
    if (!row || row.user_id !== ownerId) throw new HttpError(404, 'not_found', '卡片不存在')
    return view(row) as SiteActionCard
  }

  /** Claim a pending card exactly once. */
  claim(ownerId: string, id: string, next: 'approved' | 'rejected'): { row: CardRow; claimed: boolean } {
    const now = Date.now()
    this.expire(ownerId, now)
    const changed = this.db.prepare("UPDATE cards SET status = ?, decided_at = ? WHERE id = ? AND user_id = ? AND status = 'pending'").run(next, now, id, ownerId)
    if (changed.changes === 1) this.#updated(this.row(id)!)
    const row = this.row(id)
    if (!row || row.user_id !== ownerId) throw new HttpError(404, 'not_found', '卡片不存在')
    if (changed.changes === 0 && row.status === 'expired') throw new HttpError(409, 'expired', '这张卡过期了')
    return { row, claimed: changed.changes === 1 }
  }

  finish(ownerId: string, id: string, result: unknown): CardView {
    const changed = this.db.prepare("UPDATE cards SET status = 'done', result = ? WHERE id = ? AND user_id = ? AND status = 'approved'").run(JSON.stringify(result ?? null), id, ownerId)
    const row = this.row(id)!
    if (changed.changes === 1 && row) this.#updated(row)
    return view(row) as SiteActionCard
  }

  fail(ownerId: string, id: string, message: string): void {
    const changed = this.db.prepare("UPDATE cards SET status = 'failed', result = ? WHERE id = ? AND user_id = ? AND status IN ('approved', 'pending')").run(JSON.stringify({ message }), id, ownerId)
    if (changed.changes === 1) this.#updated(this.row(id)!)
  }

  expireAll(ownerId: string): void { this.expire(ownerId, Date.now()) }

  display(ownerId: string, id: string): CardView | undefined {
    const row = this.row(id)
    return row && row.user_id === ownerId ? view(row) : undefined
  }

  row(id: string): CardRow | undefined {
    return this.db.prepare('SELECT * FROM cards WHERE id = ?').get(id) as unknown as CardRow | undefined
  }

  private expire(ownerId: string, now: number): void {
    const rows = this.db.prepare("UPDATE cards SET status = 'expired', decided_at = ? WHERE user_id = ? AND status = 'pending' AND expires_at <= ? RETURNING *").all(now, ownerId, now) as unknown as CardRow[]
    for (const row of rows) this.#updated(row)
  }

  #cardTask(cardId: string): string {
    const row = this.db.prepare("SELECT task_id FROM bubbles WHERE id = ? AND type = 'card'").get(cardId) as unknown as { task_id: string } | undefined
    return row?.task_id ?? ''
  }

  #publishBubble(ownerId: string, input: SiteActionProposal, card: SiteActionCard): { taskId: string; payload: unknown } | null {
    const origin = this.db.prepare('SELECT id, kind FROM tasks WHERE id = ?').get(input.taskId) as unknown as { id: string; kind: string } | undefined
    const taskId = this.mainTask(ownerId).id
    const external = taskId !== origin?.id
    const roundId = external || !input.roundId ? randomUUID() : input.roundId
    if (external || !input.roundId) this.db.prepare("INSERT INTO rounds (id, task_id, status, started_at, finished_at, ref_task_id) VALUES (?, ?, 'done', ?, ?, ?)").run(roundId, taskId, Date.now(), Date.now(), origin?.id ?? null)
    let source: unknown
    if (external && origin) {
      const group = this.db.prepare('SELECT id FROM groups WHERE task_id = ?').get(origin.id) as unknown as { id: string } | undefined
      const dm = this.db.prepare('SELECT id FROM dms WHERE task_id = ?').get(origin.id) as unknown as { id: string } | undefined
      source = group ? { type: 'group', id: group.id } : dm ? { type: 'dm', id: dm.id, taskId: origin.id } : undefined
    }
    this.db.prepare("INSERT INTO bubbles (id, round_id, task_id, type, text, card, created_at, deliverable_id, page_id, file_path, question_id, channel) VALUES (?, ?, ?, 'card', NULL, ?, ?, NULL, NULL, NULL, NULL, NULL)").run(card.id, roundId, taskId, JSON.stringify(source ? { source } : {}), Date.now())
    return { taskId, payload: { taskId, roundId, messageId: card.id, type: 'card', cardView: card, ...(source ? { source } : {}) } }
  }

  #updated(row: CardRow): void {
    const taskId = this.#cardTask(row.id)
    if (taskId !== '') void this.emit(taskId, 'card.updated', { taskId, cardId: row.id, card: view(row) }).catch((failure) => console.error('card update', failure))
  }
}
