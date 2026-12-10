import { randomUUID } from 'node:crypto'

import type { ApiConfig } from '../config.js'
import type { Db } from '../db.js'
import { HttpError, type TaskManager } from '../tasks.js'

import type { Merger } from './merge.js'
import { award } from './titles.js'

interface VoteRow {
  id: string
  build_id: string
  kind: 'contest' | 'next' | 'direction'
  options: string
  closes_at: number
  status: string
  result: string | null
  decided_by: string | null
  created_at: number
  reason: string | null
}

interface Option {
  id: string
  label: string
  description: string
  previewKey?: string
}

export interface VotesDeps {
  db: Db
  config: ApiConfig
  tasks: TaskManager
  merger: Merger
}

export class Votes {
  readonly #deps: VotesDeps
  #timer: NodeJS.Timeout | undefined

  constructor(deps: VotesDeps) {
    this.#deps = deps
  }

  start(): void {
    if (this.#timer) return
    this.#timer = setInterval(() => void this.sweep().catch(() => undefined), 60_000)
    this.#timer.unref()
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer)
    this.#timer = undefined
  }

  #row(id: string): VoteRow | undefined {
    return this.#deps.db.raw.prepare('SELECT * FROM cobuild_votes WHERE id = ?').get(id) as unknown as VoteRow | undefined
  }

  async #event(buildId: string, status: 'open' | 'closed' | 'ballot', voteId: string, winner?: string, counts?: { optionId: string; count: number }[]): Promise<void> {
    const build = this.#deps.db.raw.prepare('SELECT build_task_id FROM cobuilds WHERE id = ?').get(buildId) as { build_task_id: string | null } | undefined
    if (build?.build_task_id) await this.#deps.tasks.emit(build.build_task_id, 'cobuild.vote', { buildId, voteId, status, ...(winner ? { winnerOptionId: winner } : {}), ...(counts ? { counts } : {}) })
  }

  open(buildId: string, input: { kind?: unknown; options?: unknown }): VoteRow {
    if (!['contest', 'next', 'direction'].includes(String(input.kind))) throw new HttpError(400, 'invalid_input', '投票类型不对')
    if (!Array.isArray(input.options) || input.options.length < 2 || input.options.length > 5) throw new HttpError(400, 'invalid_input', '选项要 2–5 个')
    const options: Option[] = input.options.map((raw, index) => {
      if (!raw || typeof raw !== 'object') throw new HttpError(400, 'invalid_input', '选项形状不对')
      const row = raw as Record<string, unknown>
      const label = typeof row.label === 'string' ? row.label.trim().slice(0, 60) : ''
      const description = typeof row.description === 'string' ? row.description.trim().slice(0, 120) : ''
      if (!label || !description) throw new HttpError(400, 'invalid_input', '每个选项要有 label 和 description')
      return { id: typeof row.id === 'string' ? row.id : `o${index + 1}`, label, description, ...(typeof row.previewKey === 'string' ? { previewKey: row.previewKey } : {}) }
    })
    const open = this.#deps.db.raw.prepare("SELECT 1 FROM cobuild_votes WHERE build_id = ? AND status = 'open'").get(buildId)
    if (open) throw new HttpError(409, 'conflict', '这个共建已经有投票了')
    const id = randomUUID()
    this.#deps.db.raw
      .prepare('INSERT INTO cobuild_votes (id, build_id, kind, options, closes_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, buildId, String(input.kind), JSON.stringify(options), Date.now() + this.#deps.config.cobuildVoteMinutes * 60_000, Date.now())
    void this.#event(buildId, 'open', id)
    return this.#row(id)!
  }

  ballot(voteId: string, userId: string, optionId: unknown): void {
    const vote = this.#row(voteId)
    if (!vote) throw new HttpError(404, 'not_found', '没有这个投票')
    if (vote.status !== 'open') throw new HttpError(409, 'conflict', '投票没开或已经结束')
    if (vote.closes_at <= Date.now()) throw new HttpError(409, 'conflict', '投票已经结束')
    const build = this.#deps.db.raw.prepare('SELECT status FROM cobuilds WHERE id = ?').get(vote.build_id) as { status: string } | undefined
    if (!build || build.status !== 'live') throw new HttpError(409, 'ended', '共建已经结束')
    const options = JSON.parse(vote.options) as Option[]
    if (!options.some((option) => option.id === optionId)) throw new HttpError(400, 'invalid_input', '没有这个选项')
    try {
      this.#deps.db.raw.prepare('INSERT INTO cobuild_ballots (vote_id, user_id, option_id, created_at) VALUES (?, ?, ?, ?)').run(voteId, userId, String(optionId), Date.now())
    } catch (error) {
      if (String((error as Error).message).includes('UNIQUE')) throw new HttpError(409, 'already_voted', '这次投票已经投过了')
      throw error
    }
    const counts = options.map((option) => ({ optionId: option.id, count: (this.#deps.db.raw.prepare('SELECT COUNT(*) AS n FROM cobuild_ballots WHERE vote_id = ? AND option_id = ?').get(voteId, option.id) as { n: number }).n }))
    void this.#event(vote.build_id, 'ballot', voteId, undefined, counts)
  }

  async close(voteId: string, reason?: unknown, winnerOptionId?: unknown): Promise<unknown> {
    const vote = this.#row(voteId)
    if (!vote || vote.status !== 'open') throw new HttpError(409, 'conflict', '投票已经结束')
    await this.#deps.db.raw.exec('BEGIN')
    let outcome: { optionId: string; official: boolean; reason: string | null }
    try {
      const options = JSON.parse(vote.options) as Option[]
      const counts = options.map((option) => ({
        option,
        count: (this.#deps.db.raw.prepare('SELECT COUNT(*) AS n FROM cobuild_ballots WHERE vote_id = ? AND option_id = ?').get(voteId, option.id) as { n: number }).n,
      }))
      const total = counts.reduce((sum, row) => sum + row.count, 0)
      const top = Math.max(...counts.map((row) => row.count))
      const leaders = counts.filter((row) => row.count === top)
      const tie = leaders.length > 1
      const forced = typeof winnerOptionId === 'string' ? leaders.find((row) => row.option.id === winnerOptionId) : undefined
      const official = total < this.#deps.config.cobuildQuorum || tie || forced !== undefined
      const winner = forced ?? leaders[0]!
      const why = official ? (typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 200) : tie ? '平票，官方定' : '票数不足，官方定') : null
      if (official && !forced && tie) {
        // Stable: first option wins only after the official reason is recorded.
      }
      this.#deps.db.raw
        .prepare("UPDATE cobuild_votes SET status = 'closed', result = ?, decided_by = ?, reason = ? WHERE id = ?")
        .run(JSON.stringify({ counts: counts.map((row) => ({ id: row.option.id, count: row.count })), winner: winner.option.id, total }), official ? 'official' : 'vote', why, voteId)
      outcome = { optionId: winner.option.id, official, reason: why }
    } catch (error) {
      this.#deps.db.raw.exec('ROLLBACK')
      throw error
    }
    this.#deps.db.raw.exec('COMMIT')
    await this.#event(vote.build_id, 'closed', voteId, outcome.optionId)
    const build = this.#deps.db.raw.prepare('SELECT * FROM cobuilds WHERE id = ?').get(vote.build_id) as { title: string; group_id: string | null } | undefined
    const group = build?.group_id ? this.#deps.db.groupById(build.group_id) : undefined
    const label = (JSON.parse(vote.options) as Option[]).find((option) => option.id === outcome.optionId)?.label ?? outcome.optionId
    if (group) await this.#deps.tasks.groupNotice(group.task_id, group.id, `投票结束：「${label}」胜出${outcome.reason ? `（${outcome.reason}）` : ''}`).catch(() => undefined)
    if (vote.kind === 'contest') {
      const submissions = this.#deps.db.raw.prepare("SELECT * FROM cobuild_submissions WHERE build_id = ? AND status = 'voting' ORDER BY created_at").all(vote.build_id) as unknown as { id: string; user_id: string; card_id: string }[]
      const winnerSubmission = submissions.find((submission) => {
        const option = (JSON.parse(vote.options) as Option[]).find((row) => row.id === outcome.optionId)
        return option?.previewKey === submission.id
      })
      if (winnerSubmission) {
        await this.#deps.merger.merge(winnerSubmission.id, null, `比稿「${label}」`)
        award(this.#deps.db, vote.build_id, winnerSubmission.user_id, 'champion', winnerSubmission.id)
      }
      for (const submission of submissions) {
        if (submission.id !== winnerSubmission?.id) {
          this.#deps.db.raw.prepare("UPDATE cobuild_submissions SET status = 'rejected' WHERE id = ?").run(submission.id)
          this.#deps.db.raw.prepare("INSERT INTO cobuild_decisions (id, submission_id, decision, reason, at) VALUES (?, ?, 'reject', ?, ?)").run(randomUUID(), submission.id, '比稿未入选', Date.now())
          const claim = this.#deps.db.raw.prepare('SELECT * FROM cobuild_claims WHERE card_id = ? AND released_at IS NULL').get(submission.card_id) as { id: string; side_task_id: string; user_id: string } | undefined
          if (claim) {
            this.#deps.db.raw.prepare('UPDATE cobuild_claims SET released_at = ?, reason = ? WHERE id = ?').run(Date.now(), 'vote_lost', claim.id)
            this.#deps.db.raw.prepare('UPDATE tasks SET cobuild_claim_id = NULL WHERE id = ?').run(claim.side_task_id)
            const winningCard = this.#deps.db.raw.prepare('SELECT b.project_id FROM cobuilds b WHERE b.id = ?').get(vote.build_id) as { project_id: string | null }
            if (winningCard.project_id) this.#deps.db.removeProjectMember(winningCard.project_id, claim.user_id)
          }
          this.#deps.db.raw.prepare("UPDATE cobuild_cards SET status = 'open' WHERE id = ? AND status = 'claimed'").run(submission.card_id)
        }
      }
    } else if (vote.kind === 'next') {
      this.#deps.db.raw.prepare("UPDATE cobuild_cards SET status = 'open' WHERE id = ? AND status = 'proposed'").run(outcome.optionId)
    }
    return { winner: outcome.optionId, official: outcome.official, reason: outcome.reason }
  }

  async sweep(now = Date.now()): Promise<number> {
    const due = this.#deps.db.raw.prepare("SELECT id FROM cobuild_votes WHERE status = 'open' AND closes_at <= ?").all(now) as unknown as { id: string }[]
    for (const vote of due) await this.close(vote.id).catch(() => undefined)
    return due.length
  }

  view(voteId: string, userId: string): unknown {
    const vote = this.#row(voteId)
    if (!vote) throw new HttpError(404, 'not_found', '没有这个投票')
    return { vote: this.#view(vote, userId) }
  }

  list(buildId: string, userId: string, limit?: number): unknown[] {
    const sql = `SELECT * FROM cobuild_votes WHERE build_id = ? ORDER BY created_at DESC${limit === undefined ? '' : ' LIMIT ?'}`
    const rows = this.#deps.db.raw.prepare(sql).all(...(limit === undefined ? [buildId] : [buildId, limit])) as unknown as VoteRow[]
    return rows.map((row) => this.#view(row, userId))
  }

  #view(row: VoteRow, userId: string): Record<string, unknown> {
    const counts = this.#deps.db.raw.prepare('SELECT option_id AS optionId, COUNT(*) AS n FROM cobuild_ballots WHERE vote_id = ? GROUP BY option_id').all(row.id)
    const mine = this.#deps.db.raw.prepare('SELECT option_id AS optionId FROM cobuild_ballots WHERE vote_id = ? AND user_id = ?').get(row.id, userId) as { optionId: string } | undefined
    return {
      id: row.id,
      buildId: row.build_id,
      kind: row.kind,
      options: JSON.parse(row.options),
      closesAt: new Date(row.closes_at).toISOString(),
      createdAt: new Date(row.created_at).toISOString(),
      status: row.status,
      result: row.result ? JSON.parse(row.result) : null,
      decidedBy: row.decided_by,
      reason: row.reason,
      counts,
      myOptionId: mine?.optionId ?? null,
    }
  }
}
