import { randomUUID } from 'node:crypto'

import type { EventPayloads } from '@cellar/shared'

import type { Db } from '../db.js'
import { HttpError, type TaskManager } from '../tasks.js'

import type { Merger } from './merge.js'

interface AbuseRow {
  id: string
  build_id: string
  submission_id: string
  reporter_id: string
  note: string | null
  status: string
}

export class Abuse {
  readonly #deps: { db: Db; tasks: TaskManager; merger: Merger }

  constructor(deps: { db: Db; tasks: TaskManager; merger: Merger }) {
    this.#deps = deps
  }

  async #event(buildId: string, submissionId: string, status: 'reported' | 'reverted' | 'cleared'): Promise<void> {
    const build = this.#deps.db.raw.prepare('SELECT build_task_id FROM cobuilds WHERE id = ?').get(buildId) as { build_task_id: string | null } | undefined
    if (build?.build_task_id) await this.#deps.tasks.emit(build.build_task_id, 'cobuild.abuse', { buildId, submissionId, status })
  }

  /** Report: roll the merge back first, then the lead investigates. */
  async report(userId: string, submissionId: string, note: unknown): Promise<{ rolledBack: boolean }> {
    const submission = this.#deps.db.raw.prepare('SELECT * FROM cobuild_submissions WHERE id = ?').get(submissionId) as { id: string; build_id: string; status: string } | undefined
    if (!submission) throw new HttpError(404, 'not_found', '没有这个提交')
    const id = randomUUID()
    const text = typeof note === 'string' ? note.trim().slice(0, 300) : ''
    this.#deps.db.raw.prepare("INSERT INTO cobuild_abuse (id, build_id, submission_id, reporter_id, note, status, created_at) VALUES (?, ?, ?, ?, ?, 'open', ?)").run(id, submission.build_id, submissionId, userId, text, Date.now())
    await this.#event(submission.build_id, submissionId, 'reported')
    for (const admin of this.#deps.db.raw.prepare("SELECT id FROM users WHERE role = 'admin' AND disabled = 0").all() as unknown as { id: string }[]) {
      this.#deps.db.addNotification({ id: randomUUID(), userId: admin.id, kind: 'cobuild_abuse', title: '共建提交被举报', body: text || '有人举报了一份已合并的提交', taskId: undefined })
    }
    const merge = this.#deps.db.raw.prepare('SELECT id FROM cobuild_merges WHERE submission_id = ? AND reverted_at IS NULL ORDER BY merged_at DESC LIMIT 1').get(submissionId) as { id: string } | undefined
    if (!merge) return { rolledBack: false }
    const result = await this.#deps.merger.rollback(merge.id, '被举报，先回滚再查') as { reverted?: boolean }
    if (result.reverted) {
      this.#deps.db.raw.prepare("UPDATE cobuild_abuse SET status = 'reverted' WHERE id = ?").run(id)
      await this.#event(submission.build_id, submissionId, 'reverted')
      return { rolledBack: true }
    }
    return { rolledBack: false }
  }

  async resolve(adminId: string, id: string, restore: boolean, note: unknown): Promise<void> {
    const row = this.#deps.db.raw.prepare('SELECT * FROM cobuild_abuse WHERE id = ?').get(id) as unknown as AbuseRow | undefined
    if (!row) throw new HttpError(404, 'not_found', '没有这条举报')
    const text = typeof note === 'string' ? note.trim().slice(0, 300) : ''
    if (restore) {
      await this.#deps.merger.merge(row.submission_id, null, text || '举报核实后恢复')
      this.#deps.db.raw.prepare("UPDATE cobuild_abuse SET status = 'restored' WHERE id = ?").run(id)
    } else {
      this.#deps.db.raw.prepare("UPDATE cobuild_abuse SET status = 'cleared' WHERE id = ?").run(id)
      await this.#event(row.build_id, row.submission_id, 'cleared')
    }
    this.#deps.db.addNotification({ id: randomUUID(), userId: row.reporter_id, kind: 'cobuild_abuse', title: restore ? '举报核实，改动已恢复' : '举报维持，改动不恢复', body: text, taskId: undefined })
    void adminId
  }
}
