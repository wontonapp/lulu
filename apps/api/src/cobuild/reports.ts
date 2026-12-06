import { randomUUID } from 'node:crypto'

import type { EventPayloads } from '@cellar/shared'

import type { Db } from '../db.js'
import { HttpError, type TaskManager } from '../tasks.js'

import { award } from './titles.js'

interface BuildRow {
  id: string
  title: string
  group_id: string | null
  build_task_id: string | null
  status: string
}

export interface ReportDeps {
  db: Db
  tasks: TaskManager
}

export class Reports {
  readonly #deps: ReportDeps

  constructor(deps: ReportDeps) {
    this.#deps = deps
  }

  #build(id: string): BuildRow {
    const row = this.#deps.db.raw.prepare('SELECT * FROM cobuilds WHERE id = ?').get(id) as unknown as BuildRow | undefined
    if (!row) throw new HttpError(404, 'not_found', '没有这个共建')
    return row
  }

  async #event(build: BuildRow, kind: 'cobuild.report' | 'cobuild.health', payload: EventPayloads['cobuild.report'] | EventPayloads['cobuild.health']): Promise<void> {
    if (build.build_task_id) await this.#deps.tasks.emit(build.build_task_id, kind, payload as never)
  }

  async write(buildId: string, kind: 'battle' | 'stage', body: string, modelUseId?: string): Promise<string> {
    const build = this.#build(buildId)
    const text = body.trim().slice(0, 2_000)
    if (text === '') throw new HttpError(400, 'invalid_input', '战报不能为空')
    const id = randomUUID()
    this.#deps.db.raw.prepare('INSERT INTO cobuild_reports (id, build_id, kind, body_md, model_use_id, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, buildId, kind, text, modelUseId ?? null, Date.now())
    await this.#event(build, 'cobuild.report', { buildId, reportId: id, kind })
    const group = build.group_id ? this.#deps.db.groupById(build.group_id) : undefined
    if (group) await this.#deps.tasks.groupNotice(group.task_id, group.id, `「${build.title}」的${kind === 'battle' ? '战报' : '定版报告'}出来了：/cobuild/${buildId}`).catch(() => undefined)
    return id
  }

  /** Stop intake, release open cards, award the finale, and close the build. */
  async close(buildId: string, reason: string): Promise<void> {
    const build = this.#build(buildId)
    if (build.status !== 'live') throw new HttpError(409, 'conflict', '共建已经关了')
    this.#deps.db.raw.prepare("UPDATE cobuilds SET status = 'closed', updated_at = ? WHERE id = ?").run(Date.now(), buildId)
    const claims = this.#deps.db.raw.prepare('SELECT * FROM cobuild_claims WHERE build_id = ? AND released_at IS NULL').all(buildId) as unknown as { id: string; user_id: string; card_id: string; side_task_id: string }[]
    for (const claim of claims) {
      this.#deps.db.raw.prepare('UPDATE cobuild_claims SET released_at = ?, reason = ? WHERE id = ?').run(Date.now(), 'closed', claim.id)
      this.#deps.db.raw.prepare("UPDATE cobuild_cards SET status = 'open' WHERE id = ? AND status = 'claimed'").run(claim.card_id)
      this.#deps.db.raw.prepare('UPDATE tasks SET cobuild_claim_id = NULL WHERE id = ?').run(claim.side_task_id)
    }
    const last = this.#deps.db.raw.prepare("SELECT * FROM cobuild_merges WHERE build_id = ? ORDER BY merged_at DESC LIMIT 1").get(buildId) as { submission_id: string; user_id: string } | undefined
    if (last) award(this.#deps.db, buildId, last.user_id, 'finale', last.submission_id)
    const group = build.group_id ? this.#deps.db.groupById(build.group_id) : undefined
    if (group) await this.#deps.tasks.groupNotice(group.task_id, group.id, `「${build.title}」收官了：${reason.slice(0, 120)}`).catch(() => undefined)
    const row = this.#deps.db.raw.prepare('SELECT progress_points, goal_points FROM cobuilds WHERE id = ?').get(buildId) as { progress_points: number; goal_points: number }
    await this.#event(build, 'cobuild.health', { buildId, progress: row.progress_points, goal: row.goal_points })
  }
}
