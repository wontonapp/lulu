import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, rm } from 'node:fs/promises'
import path from 'node:path'

import { mirrorTree, type Storage } from '@atelier/storage'
import type { EventPayloads } from '@cellar/shared'

import type { ApiConfig } from '../config.js'
import type { Db } from '../db.js'
import type { Paths } from '../paths.js'
import type { PreviewPublisher } from '../preview.js'
import { HttpError, type TaskManager } from '../tasks.js'
import type { ExecClient } from '../exec.js'

import type { Cobuild } from './service.js'
import { award } from './titles.js'
import { hostGit, sandboxGit } from './workspace.js'

interface Row {
  id: string
  build_id: string
  card_id: string
  claim_id: string
  user_id: string
  agent_user_id: string
  base_commit: string
  head_commit: string
  status: string
  review_task_id: string | null
  description: string
}

export interface MergerDeps {
  db: Db
  storage: Storage
  paths: Paths
  config: ApiConfig
  preview: PreviewPublisher
  tasks: TaskManager
  exec: ExecClient
  cobuild: Cobuild
  onGoal?: (buildId: string) => Promise<void>
}

export class Merger {
  readonly #deps: MergerDeps
  readonly #locks = new Map<string, Promise<unknown>>()

  constructor(deps: MergerDeps) {
    this.#deps = deps
  }

  setGoalHook(work: (buildId: string) => Promise<void>): void {
    this.#deps.onGoal = work
  }

  #serial(buildId: string, work: () => Promise<unknown>): Promise<unknown> {
    const previous = this.#locks.get(buildId) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(work)
    this.#locks.set(buildId, next)
    return next.finally(() => {
      if (this.#locks.get(buildId) === next) this.#locks.delete(buildId)
    }) as Promise<unknown>
  }

  async #worktree(buildId: string, prefix: string): Promise<{ dir: string; cleanup: () => Promise<void> }> {
    const dir = `${this.#deps.storage.worktrees(buildId)}/${prefix}-${randomUUID().slice(0, 8)}`
    await mkdir(this.#deps.storage.worktrees(buildId), { recursive: true })
    await hostGit(this.#deps.storage.template(buildId), ['worktree', 'add', '--detach', dir, 'main'])
    return { dir, cleanup: async () => { await rm(dir, { recursive: true, force: true }).catch(() => undefined); await hostGit(this.#deps.storage.template(buildId), ['worktree', 'prune']).catch(() => undefined) } }
  }

  /** Merge one reviewed/voted submission; a conflict aborts and keeps the claim. */
  merge(submissionId: string, taskId: string | null, note?: string): Promise<unknown> {
    const row = this.#deps.db.raw.prepare('SELECT * FROM cobuild_submissions WHERE id = ?').get(submissionId) as unknown as Row | undefined
    if (!row) throw new HttpError(404, 'not_found', '没有这个提交')
    return this.#serial(row.build_id, async () => {
      const fresh = this.#deps.db.raw.prepare('SELECT * FROM cobuild_submissions WHERE id = ?').get(submissionId) as unknown as Row
      const allowed = fresh.status === 'reviewing' || fresh.status === 'voting' || (fresh.status === 'reverted' && taskId === null)
      if (!allowed) throw new HttpError(409, 'conflict', '这份提交不在可合并状态')
      if (fresh.status === 'reviewing' && taskId && fresh.review_task_id !== taskId) throw new HttpError(409, 'conflict', '这个审核会话不对')
      const build = this.#deps.db.raw.prepare('SELECT * FROM cobuilds WHERE id = ?').get(fresh.build_id) as unknown as { id: string; title: string; page_task_id: string | null; official_id: string | null; group_id: string | null; build_task_id: string | null; project_id: string | null; mode: string; progress_points: number; goal_points: number } | undefined
      const claim = this.#deps.db.raw.prepare('SELECT * FROM cobuild_claims WHERE id = ?').get(fresh.claim_id) as unknown as { user_id: string; side_task_id: string; card_id: string } | undefined
      const card = this.#deps.db.raw.prepare('SELECT * FROM cobuild_cards WHERE id = ?').get(fresh.card_id) as unknown as { type: string; core: number; points: number; title: string } | undefined
      if (!build?.page_task_id || !build.official_id || !claim || !card) throw new HttpError(409, 'conflict', '共建没有页面或提交不完整')
      const taskDir = this.#deps.paths.task(claim.user_id, claim.side_task_id)
      const branch = `merge/${fresh.id}-${randomUUID().slice(0, 6)}`
      const git = { exec: this.#deps.exec, taskId: claim.side_task_id, userId: claim.user_id }
      await this.#deps.exec.run({ taskId: claim.side_task_id, userId: claim.user_id, command: "rm -f '/task/.cobuild-merge.bundle'", timeoutMs: 10_000 })
      await sandboxGit(git, undefined, ['update-ref', 'refs/cobuild/merge', fresh.head_commit], 30_000)
      await sandboxGit(git, undefined, ['bundle', 'create', '/task/.cobuild-merge.bundle', 'refs/cobuild/merge'], 120_000)
      const work = await this.#worktree(build.id, 'm')
      try {
        const bundle = `${work.dir}.bundle`
        await copyFile(path.join(taskDir, '.cobuild-merge.bundle'), bundle)
        await hostGit(work.dir, ['fetch', bundle, 'refs/cobuild/merge'])
        const fetched = (await hostGit(work.dir, ['rev-parse', 'FETCH_HEAD'])).trim()
        if (fetched !== fresh.head_commit) throw new HttpError(409, 'conflict', `提交对象对不上（${fetched}）`)
        await hostGit(work.dir, ['branch', '-f', branch, 'FETCH_HEAD'])
        try {
          await hostGit(work.dir, ['rebase', 'main', branch])
        } catch {
          await hostGit(work.dir, ['rebase', '--abort']).catch(() => undefined)
          this.#deps.db.raw.prepare("UPDATE cobuild_submissions SET status = 'conflict' WHERE id = ?").run(fresh.id)
          this.#deps.db.raw.prepare("INSERT INTO cobuild_decisions (id, submission_id, decision, reason, by_task_id, at) VALUES (?, ?, 'reject', ?, ?, ?)").run(randomUUID(), fresh.id, '基于最新版重做', taskId, Date.now())
          await this.#event(build.build_task_id, 'cobuild.review', { buildId: build.id, submissionId: fresh.id, decision: 'reject', reason: '基于最新版重做' })
          return { conflict: true, message: '有冲突，已经退回；先同步最新版再交' }
        }
        const tree = await hostGit(work.dir, ['ls-tree', '-r', branch])
        if (/^120000 /m.test(tree)) {
          this.#deps.db.raw.prepare("UPDATE cobuild_submissions SET status = 'conflict' WHERE id = ?").run(fresh.id)
          await this.#event(build.build_task_id, 'cobuild.review', { buildId: build.id, submissionId: fresh.id, decision: 'reject', reason: '提交里有符号链接' })
          return { conflict: true, message: '提交里有符号链接，先去掉再交' }
        }
        await hostGit(this.#deps.storage.template(build.id), ['merge', '--ff-only', branch])
        const commit = (await hostGit(work.dir, ['rev-parse', branch])).trim()
        const pageTaskDir = this.#deps.paths.task(build.official_id, build.page_task_id)
        await mirrorTree(`${work.dir}/public`, `${pageTaskDir}/public`, { dirMode: 0o777, fileMode: 0o666, skipLinks: true })
        const published = await this.#deps.preview.publish(build.official_id, build.page_task_id)
        const mergeId = randomUUID()
        const text = note?.trim() || fresh.description.slice(0, 80)
        this.#deps.db.raw.exec('BEGIN')
        try {
          this.#deps.db.raw.prepare('INSERT INTO cobuild_merges (id, build_id, submission_id, user_id, agent_user_id, commit_sha, page_id, page_version, merged_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(mergeId, build.id, fresh.id, claim.user_id, fresh.agent_user_id, commit, published.page.id, published.version, Date.now())
          this.#deps.db.raw.prepare("UPDATE cobuild_submissions SET status = 'merged', page_version = ? WHERE id = ?").run(published.version, fresh.id)
          this.#deps.db.raw.prepare("INSERT INTO cobuild_decisions (id, submission_id, decision, reason, by_task_id, at) VALUES (?, ?, 'merge', ?, ?, ?)").run(randomUUID(), fresh.id, text, taskId, Date.now())
          this.#deps.db.raw.prepare("UPDATE cobuild_cards SET status = 'done' WHERE id = ?").run(fresh.card_id)
          if (card.core === 1) this.#deps.db.raw.prepare('UPDATE cobuilds SET progress_points = progress_points + ? WHERE id = ?').run(card.points, build.id)
          this.#deps.db.raw.prepare('UPDATE cobuild_claims SET released_at = ?, reason = ? WHERE id = ?').run(Date.now(), 'merged', fresh.claim_id)
          this.#deps.db.raw.prepare('UPDATE tasks SET cobuild_claim_id = NULL WHERE id = ?').run(claim.side_task_id)
          this.#deps.db.raw.exec('COMMIT')
        } catch (error) {
          this.#deps.db.raw.exec('ROLLBACK')
          throw error
        }
        if (build.project_id) this.#deps.db.removeProjectMember(build.project_id, claim.user_id)
        const names = this.#deps.db.raw.prepare('SELECT kind FROM cobuild_titles WHERE build_id = ?').all(build.id) as unknown as { kind: string }[]
        if (!names.some((row) => row.kind === 'first')) award(this.#deps.db, build.id, claim.user_id, 'first', fresh.id)
        if (card.type === 'bugfix') award(this.#deps.db, build.id, claim.user_id, 'bug', fresh.id)
        if (card.type === 'research') award(this.#deps.db, build.id, claim.user_id, 'scout', fresh.id)
        const agent = this.#deps.db.user(claim.user_id)
        const agentName = agent?.display_name.trim() || agent?.username || '有人'
        const url = this.#deps.preview.pageUrl(published.page.id, 'index.html', build.official_id)
        this.#deps.cobuild.hallChanged(build.id)
        await this.#event(build.build_task_id, 'cobuild.merge', { buildId: build.id, submissionId: fresh.id, mergeId, userId: claim.user_id, agentName, summary: text, pageId: published.page.id, pageVersion: published.version, url: url.url })
        const group = build.group_id ? this.#deps.db.groupById(build.group_id) : undefined
        if (group) await this.#deps.tasks.groupNotice(group.task_id, group.id, `${agentName} 刚加上了「${card.title}」`).catch(() => undefined)
        const updated = this.#deps.db.raw.prepare('SELECT progress_points, goal_points, mode FROM cobuilds WHERE id = ?').get(build.id) as { progress_points: number; goal_points: number; mode: string }
        if (updated.mode === 'goal' && updated.progress_points >= updated.goal_points) await this.#deps.onGoal?.(build.id).catch(() => undefined)
        return { mergeId, pageVersion: published.version, commit }
      } finally {
        await rm(`${work.dir}.bundle`, { force: true }).catch(() => undefined)
        await work.cleanup()
      }
    })
  }

  /** Revert one merge on current main; conflicts are recorded, never hidden. */
  rollback(mergeId: string, reason: string): Promise<unknown> {
    const merge = this.#deps.db.raw.prepare('SELECT * FROM cobuild_merges WHERE id = ?').get(mergeId) as unknown as { id: string; build_id: string; commit_sha: string; submission_id: string; user_id: string; page_id: string; page_version: number; reverted_at: number | null } | undefined
    if (!merge) throw new HttpError(404, 'not_found', '没有这条合并')
    return this.#serial(merge.build_id, async () => {
      const final = this.#deps.db.raw.prepare('SELECT * FROM cobuild_merges WHERE id = ?').get(mergeId) as typeof merge
      if (final.reverted_at) throw new HttpError(409, 'conflict', '已经回滚过了')
      const build = this.#deps.db.raw.prepare('SELECT * FROM cobuilds WHERE id = ?').get(final.build_id) as unknown as { id: string; official_id: string | null; page_task_id: string | null; build_task_id: string | null } | undefined
      if (!build?.official_id || !build.page_task_id) throw new HttpError(409, 'conflict', '共建没有页面')
      const work = await this.#worktree(build.id, 'r')
      let tip: string
      try {
        try {
          await hostGit(work.dir, ['revert', '--no-edit', final.commit_sha])
        } catch {
          await hostGit(work.dir, ['revert', '--abort']).catch(() => undefined)
          this.#deps.db.raw.prepare('UPDATE cobuild_merges SET revert_failed = ? WHERE id = ?').run(reason, final.id)
          return { conflict: true, message: '回滚有冲突，留给管理员处理' }
        }
        tip = (await hostGit(work.dir, ['rev-parse', 'HEAD'])).trim()
        await hostGit(this.#deps.storage.template(build.id), ['merge', '--ff-only', tip])
        const pageTaskDir = this.#deps.paths.task(build.official_id, build.page_task_id)
        await mirrorTree(`${work.dir}/public`, `${pageTaskDir}/public`, { dirMode: 0o777, fileMode: 0o666, skipLinks: true })
        const published = await this.#deps.preview.publish(build.official_id, build.page_task_id)
        this.#deps.db.raw.prepare('UPDATE cobuild_merges SET reverted_at = ?, revert_commit = ? WHERE id = ?').run(Date.now(), tip, final.id)
        this.#deps.db.raw.prepare("UPDATE cobuild_submissions SET status = 'reverted' WHERE id = ?").run(final.submission_id)
        this.#deps.cobuild.hallChanged(build.id)
        await this.#event(build.build_task_id, 'cobuild.rollback', { buildId: build.id, mergeId: final.id, pageVersion: published.version })
        const group = this.#deps.db.raw.prepare('SELECT group_id FROM cobuilds WHERE id = ?').get(build.id) as { group_id: string | null }
        const row = group.group_id ? this.#deps.db.groupById(group.group_id) : undefined
        if (row) await this.#deps.tasks.groupNotice(row.task_id, row.id, `撤下了一处合并：${reason}`).catch(() => undefined)
        return { reverted: true, pageVersion: published.version }
      } finally {
        await rm(`${work.dir}.bundle`, { force: true }).catch(() => undefined)
        await work.cleanup()
      }
    })
  }

  async #event(taskId: string | null, kind: 'cobuild.review' | 'cobuild.merge' | 'cobuild.rollback', payload: EventPayloads['cobuild.review'] | EventPayloads['cobuild.merge'] | EventPayloads['cobuild.rollback']): Promise<void> {
    if (taskId) await this.#deps.tasks.emit(taskId, kind, payload as never)
  }
}
