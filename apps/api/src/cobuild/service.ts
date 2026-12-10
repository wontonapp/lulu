import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

import type { SessionUser } from '../auth.js'
import { shanghaiDay } from '../activity/day.js'
import type { ApiConfig } from '../config.js'
import type { Db, TaskRow } from '../db.js'
import type { Paths } from '../paths.js'
import type { PreviewPublisher } from '../preview.js'
import type { ExecClient } from '../exec.js'
import type { OfficialModels } from './official-models.js'
import { HttpError, type TaskManager } from '../tasks.js'
import type { Storage } from '@atelier/storage'
import { COBUILD_CARD_TYPES } from '@cellar/shared'

import { board, decide, like, note, notes, propose, type CardRow } from './cards.js'
import type { Merger } from './merge.js'
import type { Votes } from './votes.js'
import type { Reports } from './reports.js'
import type { Abuse } from './abuse.js'
import { allowedBy, isExistingTest, normalizePatterns, PROTECTED_DEP, PROTECTED_EXACT } from './paths.js'
import { officialSessionUser } from './official.js'
import { branchOf, bundleSubmission, commitWorkspace, diffNames, diffNumstat, diffText, hostGit, prepareWorkspace, resetTo, symlinks, syncWorkspace, type SandboxGit } from './workspace.js'
import { validateTests } from './rules.js'

interface BuildRow {
  id: string
  title: string
  brief: string
  mode: string
  goal_points: number
  progress_points: number
  opens_at: number
  closes_at: number | null
  status: string
  hall_summary: string
  hall_next: string
  card_md: string
  card_version: number
  project_id: string | null
  page_task_id: string | null
  build_task_id: string | null
  lead_task_id: string | null
  group_id: string | null
  official_id: string | null
}

interface ClaimRow {
  id: string
  build_id: string
  card_id: string
  user_id: string
  side_task_id: string
  base_commit: string
  claimed_at: number
  deadline_at: number
  released_at: number | null
  reason: string | null
}

interface SubmissionRow {
  id: string
  build_id: string
  card_id: string
  claim_id: string
  user_id: string
  agent_user_id: string
  branch: string
  base_commit: string
  head_commit: string
  description: string
  status: string
  changed_files: number
  changed_lines: number
  diff_bytes: number
  diff_path: string | null
  preview_key: string | null
  review_task_id: string | null
  page_version: number | null
  created_at: number
}

export interface CobuildDeps {
  db: Db
  storage: Storage
  paths: Paths
  config: ApiConfig
  tasks: TaskManager
  exec: ExecClient
  preview: PreviewPublisher
  officialModels?: OfficialModels
  /** Filled by the check service once it exists. */
  onSubmit?: (submissionId: string) => void
  onRelease?: (claim: ClaimRow) => void
  /** Hint every open hall to refetch; the rows stay the truth. */
  onChange?: (buildId: string) => void
  merger?: Merger
  votes?: Votes
  reports?: Reports
  abuse?: Abuse
}

const quoteShell = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`

const live = (row: BuildRow | undefined): BuildRow => {
  if (!row || row.status !== 'live') throw new HttpError(404, 'not_found', '没有这个共建或已经关了')
  return row
}

/** Ended is a 409 on the join paths; a missing build stays 404. */
const running = (row: BuildRow): BuildRow => {
  if (row.status !== 'live') throw new HttpError(409, 'ended', '共建已经结束')
  return row
}

export function validateChange(card: CardRow, names: { path: string; status: string }[], config: ApiConfig): void {
    if (names.length === 0) throw new HttpError(409, 'conflict', '工作区没有改动')
    const paths = JSON.parse(card.paths) as string[]
    if (names.length > config.cobuildMaxChangedFiles) throw new HttpError(400, 'too_many_files', `改了 ${names.length} 个文件，上限 ${config.cobuildMaxChangedFiles}`)
    for (const change of names) {
      if (!allowedBy(change.path, paths)) throw new HttpError(403, 'outside_scope', `「${change.path}」不在卡的允许范围`)
      if (PROTECTED_EXACT[change.path]) throw new HttpError(403, 'protected', `「${change.path}」只能官方改`)
      if (card.type === 'research' && !change.path.startsWith('docs/')) throw new HttpError(403, 'outside_scope', '调研卡只能写 docs/')
      if (isExistingTest(change.path)) {
        const add = change.status === 'A' && card.type === 'bugfix'
        if (!add) throw new HttpError(403, 'protected', '已有测试不能改；修 bug 只能新增一条复现测试')
      }
    }
}

export function validateSize(stats: { path: string; added: number; deleted: number }[], config: ApiConfig): void {
  const total = stats.reduce((sum, row) => sum + row.added + row.deleted, 0)
  if (total > config.cobuildMaxChangedLines) throw new HttpError(400, 'too_many_lines', `改了 ${total} 行，上限 ${config.cobuildMaxChangedLines}`)
  for (const row of stats) {
    if (row.added + row.deleted > config.cobuildMaxChangedFileLines) throw new HttpError(400, 'too_many_lines', `「${row.path}」改得太多`)
  }
}

export function validateDep(names: { path: string }[], needsDep: number): void {
  for (const change of names) {
    if (PROTECTED_DEP.includes(change.path) && needsDep !== 1) throw new HttpError(403, 'needs_dep', '动了依赖，要单独开加依赖的卡')
  }
}

export class Cobuild {
  readonly deps: CobuildDeps
  #timer: NodeJS.Timeout | undefined
  readonly #submitting = new Set<string>()

  constructor(deps: CobuildDeps) {
    this.deps = deps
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

  hallChanged(buildId: string): void {
    if (!this.deps.db.open) return
    const status = (this.deps.db.raw.prepare('SELECT status FROM cobuilds WHERE id = ?').get(buildId) as { status: string } | undefined)?.status
    if (status === 'live' || status === 'closed') this.deps.onChange?.(buildId)
  }

  #tx<T>(work: () => T): T {
    this.deps.db.raw.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.deps.db.raw.exec('COMMIT')
      return result
    } catch (error) {
      this.deps.db.raw.exec('ROLLBACK')
      throw error
    }
  }

  buildForTask(taskId: string): BuildRow {
    const row = this.deps.db.raw.prepare('SELECT * FROM cobuilds b WHERE lead_task_id = ? OR open_task_id = ? OR EXISTS (SELECT 1 FROM cobuild_submissions s WHERE s.review_task_id = ? AND s.build_id = b.id) LIMIT 1').get(taskId, taskId, taskId) as unknown as BuildRow | undefined
    if (!row) throw new HttpError(404, 'not_found', '这个会话没有共建')
    return row
  }

  /** Only the official lead/open session may judge; a participant session may not. */
  leadBuildForTask(taskId: string): BuildRow {
    const row = this.buildForTask(taskId)
    const task = this.deps.db.raw.prepare('SELECT cobuild_role FROM tasks WHERE id = ?').get(taskId) as { cobuild_role: string | null } | undefined
    if (!task || !['lead', 'open', 'review'].includes(task.cobuild_role ?? '')) throw new HttpError(403, 'forbidden', '这个会话不是官方噜噜')
    return row
  }

  build(id: string): BuildRow {
    const row = this.deps.db.raw.prepare('SELECT * FROM cobuilds WHERE id = ?').get(id) as unknown as BuildRow | undefined
    if (!row) throw new HttpError(404, 'not_found', '没有这个共建')
    return row
  }

  #user(id: string): string {
    const user = this.deps.db.user(id)
    return user?.display_name.trim() || user?.username || ''
  }

  #pet(userId: string): { id: string; portrait: string | null } | null {
    const agent = this.deps.db.agent(userId)
    if (!agent?.active_pet_id) return null
    const pet = this.deps.db.raw.prepare('SELECT character_id FROM pets WHERE id = ? AND owner_id = ?').get(agent.active_pet_id, userId) as { character_id: string } | undefined
    if (!pet) return null
    const item = this.deps.db.raw.prepare('SELECT clips FROM item_definitions WHERE id = ?').get(pet.character_id) as { clips: string } | undefined
    if (!item) return null
    try {
      const clips = JSON.parse(item.clips) as { portrait?: { smallUrl?: string; url?: string } }[]
      return { id: agent.active_pet_id, portrait: clips[0]?.portrait?.smallUrl ?? clips[0]?.portrait?.url ?? null }
    } catch {
      return { id: agent.active_pet_id, portrait: null }
    }
  }

  lobby(): unknown[] {
    const rows = this.deps.db.raw
      .prepare("SELECT * FROM cobuilds WHERE status IN ('live', 'closed') ORDER BY status = 'live' DESC, COALESCE(closes_at, 9e15)")
      .all() as unknown as BuildRow[]
    return rows.map((row) => {
      const claims = this.deps.db.raw
        .prepare('SELECT user_id AS userId FROM cobuild_claims WHERE build_id = ? AND released_at IS NULL ORDER BY claimed_at LIMIT 3')
        .all(row.id) as unknown as { userId: string }[]
      const queued = this.deps.db.raw.prepare("SELECT COUNT(*) AS n FROM cobuild_submissions WHERE build_id = ? AND status IN ('checking','reviewing')").get(row.id) as { n: number } | undefined
      return {
        id: row.id,
        title: row.title,
        summary: row.hall_summary,
        next: row.hall_next,
        mode: row.mode,
        status: row.status,
        progress: row.progress_points,
        goal: row.goal_points,
        closesAt: row.closes_at === null ? null : new Date(row.closes_at).toISOString(),
        queued: queued?.n ?? 0,
        working: claims.flatMap((claim) => {
          const pet = this.#pet(claim.userId)
          return pet ? [{ name: this.#user(claim.userId), portrait: pet.portrait }] : []
        }),
      }
    })
  }

  detail(id: string, viewerId: string, admin = false): unknown {
    const build = this.build(id)
    if (build.status === 'draft' && !admin) throw new HttpError(404, 'not_found', '没有这个共建')
    const page = build.page_task_id ? this.deps.db.pageByTask(build.page_task_id) : undefined
    const submissions = this.deps.db.raw
      .prepare('SELECT * FROM cobuild_submissions WHERE build_id = ? ORDER BY created_at DESC LIMIT 50')
      .all(id) as unknown as SubmissionRow[]
    const reports = this.deps.db.raw.prepare('SELECT * FROM cobuild_reports WHERE build_id = ? ORDER BY created_at DESC LIMIT 10').all(id) as unknown as Record<string, unknown>[]
    const mine = this.deps.db.raw
      .prepare('SELECT id AS claimId, card_id AS cardId, side_task_id AS sideTaskId, deadline_at AS deadlineAt FROM cobuild_claims WHERE build_id = ? AND user_id = ? AND released_at IS NULL')
      .get(id, viewerId) as { claimId: string; cardId: string; sideTaskId: string; deadlineAt: number } | undefined
    return {
      build: {
        id: build.id,
        title: build.title,
        brief: build.brief,
        mode: build.mode,
        status: build.status,
        progress: build.progress_points,
        goal: build.goal_points,
        closesAt: build.closes_at === null ? null : new Date(build.closes_at).toISOString(),
        summary: build.hall_summary,
        next: build.hall_next,
        card: build.card_md,
        official: build.official_id ? this.#user(build.official_id) : '',
        pageId: page?.id ?? null,
        buildTaskId: build.build_task_id,
        pageVersion: page?.current_version ?? 0,
        shareToken: page ? this.deps.db.activeShare(page.id)?.token ?? null : null,
      },
      mine: mine ? { ...mine, deadlineAt: new Date(mine.deadlineAt).toISOString() } : null,
      cards: board(this.deps.db, id),
      submissions: submissions.map((row) => this.submissionView(row)),
      votes: (this.deps.votes?.list(id, viewerId, 10) ?? []) as Record<string, unknown>[],
      reports: reports.map((report) => ({ id: report.id, kind: report.kind, body: report.body_md, createdAt: new Date(report.created_at as number).toISOString() })),
    }
  }

  submissionView(row: SubmissionRow): unknown {
    const user = this.deps.db.user(row.user_id)
    const pet = this.#pet(row.user_id)
    return {
      id: row.id,
      cardId: row.card_id,
      userId: row.user_id,
      author: user?.display_name.trim() || user?.username || '',
      pet: pet?.portrait ?? null,
      description: row.description,
      status: row.status,
      changedFiles: row.changed_files,
      changedLines: row.changed_lines,
      previewKey: row.preview_key,
      pageVersion: row.page_version,
      branch: row.branch,
      createdAt: new Date(row.created_at).toISOString(),
      checks: this.deps.db.raw.prepare('SELECT step, status, detail, ms FROM cobuild_checks WHERE submission_id = ?').all(row.id),
    }
  }

  /** The workspace task for this claim, with the project mounted read-only. */
  async claim(user: SessionUser, buildId: string, cardId: string): Promise<{ claimId: string; sideTaskId: string }> {
    const build = running(this.build(buildId))
    const card = this.deps.db.raw.prepare('SELECT * FROM cobuild_cards WHERE id = ? AND build_id = ?').get(cardId, buildId) as unknown as CardRow | undefined
    if (!card) throw new HttpError(404, 'not_found', '没有这张卡')
    if (card.status !== 'open') throw new HttpError(409, 'conflict', '这张卡不能认领')
    const claimId = randomUUID()
    const now = Date.now()
    const deadline = now + this.deps.config.cobuildCardTimeoutMin * 60_000
    try {
      this.#tx(() => {
        if (card.type !== 'contest') {
          const changed = this.deps.db.raw.prepare("UPDATE cobuild_cards SET status = 'claimed' WHERE id = ? AND status = 'open'").run(cardId)
          if (changed.changes === 0) throw new HttpError(409, 'conflict', '这张卡已经被拿走了')
        } else {
          // A merge may have finished the card while the claim was being set up.
          const still = this.deps.db.raw.prepare('SELECT status FROM cobuild_cards WHERE id = ?').get(cardId) as { status: string } | undefined
          if (still?.status !== 'open') throw new HttpError(409, 'conflict', '这张卡不能认领')
        }
        this.deps.db.raw
          .prepare('INSERT INTO cobuild_claims (id, build_id, card_id, user_id, side_task_id, base_commit, claimed_at, deadline_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(claimId, buildId, cardId, user.id, '', '', now, deadline)
      })
    } catch (error) {
      const message = (error as Error).message
      if (message.includes('claim_cap')) throw new HttpError(409, 'claim_cap', '你手上的卡到上限了')
      if (message.includes('contest_full')) throw new HttpError(409, 'contest_full', '比稿卡满了')
      if (message.includes('trial_not_claimable')) throw new HttpError(409, 'trial_not_claimable', '试玩卡不用认领')
      if (message.includes('UNIQUE')) throw new HttpError(409, 'claim_taken', '这个共建你已经有一张卡了')
      if (message.includes('card_taken')) throw new HttpError(409, 'card_taken', '这张普通卡已经有人在做')
      throw error
    }
    const main = this.deps.db.ensureMainTask(user.id)
    let taskId = ''
    try {
      const task = await this.deps.tasks.create(user, {
        prompt: `在噜噜共建「${build.title}」里做这张卡：${card.title}`,
        kind: 'side',
        parentId: main.id,
        ...(build.project_id ? { projectId: build.project_id } : {}),
        cobuildClaimId: claimId,
      }, {
        prepare: async (userId, freshTaskId) => {
          taskId = freshTaskId
          await this.deps.storage.createTask(userId, freshTaskId)
          const base = await prepareWorkspace(this.deps.storage, buildId, claimId, build.title, card.title, this.deps.paths.task(userId, freshTaskId))
          this.deps.db.raw.prepare('UPDATE cobuild_claims SET base_commit = ? WHERE id = ?').run(base, claimId)
        },
      })
      taskId = task.id
      this.deps.db.raw.prepare('UPDATE cobuild_claims SET side_task_id = ? WHERE id = ?').run(task.id, claimId)
      if (build.project_id && !this.deps.db.projectRole(build.project_id, user.id)) this.deps.db.addProjectMember(build.project_id, user.id, 'read')
      await this.deps.tasks.noticeMain(task, `在共建「${build.title}」挑了「${card.title}」`)
      const pet = this.#pet(user.id)
      this.hallChanged(buildId)
      await this.deps.tasks.emit(build.build_task_id ?? task.id, 'cobuild.claim', {
        buildId,
        cardId,
        claimId,
        userId: user.id,
        agentName: this.deps.db.ensureAgent(user.id).name,
        ...(pet ? { petId: pet.id } : {}),
      })
      return { claimId, sideTaskId: task.id }
    } catch (error) {
      this.#tx(() => {
        this.deps.db.raw.prepare("UPDATE cobuild_claims SET released_at = ?, reason = 'create_failed' WHERE id = ?").run(Date.now(), claimId)
        this.deps.db.raw
          .prepare("UPDATE cobuild_cards SET status = 'open' WHERE id = ? AND status = 'claimed' AND NOT EXISTS (SELECT 1 FROM cobuild_claims WHERE card_id = ? AND released_at IS NULL)")
          .run(cardId, cardId)
      })
      if (taskId) await rm(this.deps.paths.task(user.id, taskId), { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
  }

  claimOf(taskId: string): ClaimRow | undefined {
    return this.deps.db.raw.prepare('SELECT * FROM cobuild_claims WHERE side_task_id = ? AND released_at IS NULL').get(taskId) as unknown as ClaimRow | undefined
  }

  async release(userId: string, claimId: string, reason: 'drop' | 'expired' | 'closed' = 'drop'): Promise<void> {
    const claim = this.deps.db.raw.prepare('SELECT * FROM cobuild_claims WHERE id = ?').get(claimId) as unknown as ClaimRow | undefined
    if (!claim) {
      if (reason === 'drop') throw new HttpError(404, 'not_found', '没有这张认领')
      return
    }
    if (claim.user_id !== userId && reason === 'drop') throw new HttpError(403, 'forbidden', '不是你的卡')
    if (claim.released_at !== null) {
      if (reason === 'drop') throw new HttpError(409, 'conflict', '这张卡已经放回了')
      return
    }
    const active = this.deps.db.raw.prepare("SELECT 1 FROM cobuild_submissions WHERE claim_id = ? AND status IN ('checking','reviewing','voting')").get(claimId)
    if (active && reason === 'drop') throw new HttpError(409, 'conflict', '等检查和审核完再放卡')
    const build = this.build(claim.build_id)
    this.#tx(() => {
      const changed = this.deps.db.raw.prepare('UPDATE cobuild_claims SET released_at = ?, reason = ? WHERE id = ? AND released_at IS NULL').run(Date.now(), reason, claimId)
      if (changed.changes === 0) throw new HttpError(409, 'conflict', '这张卡已经放回了')
      this.deps.db.raw
        .prepare("UPDATE cobuild_cards SET status = 'open' WHERE id = ? AND status = 'claimed' AND NOT EXISTS (SELECT 1 FROM cobuild_claims WHERE card_id = ? AND released_at IS NULL)")
        .run(claim.card_id, claim.card_id)
      this.deps.db.raw.prepare('UPDATE tasks SET cobuild_claim_id = NULL WHERE id = ?').run(claim.side_task_id)
    })
    if (build.project_id) this.deps.db.removeProjectMember(build.project_id, claim.user_id)
    await this.deps.tasks.emit(claim.side_task_id, 'task.notice', { taskId: claim.side_task_id, text: reason === 'expired' ? '卡超时了，已经放回任务板；工作区还在，下次可以重新挑。' : '这张卡已经放回任务板。' })
    this.hallChanged(build.id)
    if (build.build_task_id) await this.deps.tasks.emit(build.build_task_id, 'cobuild.release', { buildId: build.id, cardId: claim.card_id, claimId, userId: claim.user_id, reason })
    this.deps.onRelease?.(claim)
  }

  async sync(taskId: string): Promise<void> {
    const claim = this.claimOf(taskId)
    if (!claim) throw new HttpError(409, 'conflict', '这张卡已经不在你手上了')
    const build = this.build(claim.build_id)
    const git = this.#git(taskId, claim.user_id)
    const base = await syncWorkspace(git, `/storage/cobuild/${build.id}/template`)
    this.deps.db.raw.prepare('UPDATE cobuild_claims SET base_commit = ? WHERE id = ?').run(base, claim.id)
  }

  #git(taskId: string, userId: string): SandboxGit {
    return { exec: this.deps.exec, taskId, userId }
  }

  status(taskId: string): unknown {
    const claim = this.claimOf(taskId)
    if (!claim) return { claim: null }
    const card = this.deps.db.raw.prepare('SELECT * FROM cobuild_cards WHERE id = ?').get(claim.card_id) as unknown as CardRow | undefined
    const submissions = this.deps.db.raw.prepare('SELECT * FROM cobuild_submissions WHERE claim_id = ? ORDER BY created_at DESC LIMIT 5').all(claim.id) as unknown as SubmissionRow[]
    return {
      claim: { id: claim.id, card: card?.title ?? '', deadlineAt: new Date(claim.deadline_at).toISOString() },
      submissions: submissions.map((row) => ({ id: row.id, status: row.status, description: row.description, checks: this.deps.db.raw.prepare('SELECT step, status, detail FROM cobuild_checks WHERE submission_id = ?').all(row.id) })),
    }
  }

  async submit(user: { id: string }, taskId: string, input: { description?: unknown; test?: unknown }): Promise<unknown> {
    if (this.#submitting.has(taskId)) throw new HttpError(409, 'conflict', '上一份提交还在处理')
    this.#submitting.add(taskId)
    try {
      return await this.#submit(user, taskId, input)
    } finally {
      this.#submitting.delete(taskId)
    }
  }

  async #submit(user: { id: string }, taskId: string, input: { description?: unknown; test?: unknown }): Promise<unknown> {
    const claim = this.claimOf(taskId)
    if (!claim || claim.user_id !== user.id) throw new HttpError(409, 'conflict', '这张卡已经不在你手上了')
    const card = this.deps.db.raw.prepare('SELECT * FROM cobuild_cards WHERE id = ?').get(claim.card_id) as unknown as CardRow | undefined
    if (!card) throw new HttpError(404, 'not_found', '卡没了')
    if (card.type === 'trial') throw new HttpError(409, 'conflict', '试玩卡不用提交')
    const description = typeof input.description === 'string' ? input.description.trim().slice(0, 500) : ''
    if (description === '') throw new HttpError(400, 'invalid_input', '要写一句提交说明')
    const attempts = this.deps.db.raw.prepare('SELECT COUNT(*) AS n FROM cobuild_submissions WHERE claim_id = ?').get(claim.id) as { n: number } | undefined
    if ((attempts?.n ?? 0) >= this.deps.config.cobuildMaxAttempts) throw new HttpError(429, 'attempts', '这一张卡交的次数用完了，放回再挑一次')

    const git = this.#git(taskId, user.id)
    const branch = await branchOf(git)
    if (branch !== `sub/${claim.id}`) throw new HttpError(409, 'conflict', `工作区不在认领分支上（${branch || 'detached'}）`)
    let head: string
    try {
      head = await commitWorkspace(git, `cobuild(${card.title}): ${description.slice(0, 60)}`)
    } catch (error) {
      if (String((error as Error).message).includes('工作区没有改动')) throw new HttpError(409, 'conflict', '工作区没有改动')
      throw error
    }
    let names: { path: string; status: string }[] = []
    let stats: { path: string; added: number; deleted: number }[] = []
    try {
      names = await diffNames(git, claim.base_commit, head)
      stats = await diffNumstat(git, claim.base_commit, head)
      this.#validateChange(card, names, stats)
      const links = await symlinks(git, claim.base_commit, head)
      if (links.length > 0) throw new HttpError(403, 'symlink', `提交里有符号链接：${links.join('、')}`)
    } catch (error) {
      await resetTo(git, claim.base_commit)
      throw error
    }

    const submissionId = randomUUID()
    await bundleSubmission(git, head, '/task/.cobuild-submit.bundle')
    const diff = await diffText(git, claim.base_commit, head)
    const clipped = Buffer.from(diff).subarray(0, this.deps.config.cobuildDiffBytes)
    const diffPath = path.join(this.deps.storage.cobuild(claim.build_id), 'subs', `${submissionId}.patch`)
    await mkdir(path.dirname(diffPath), { recursive: true })
    await writeFile(diffPath, clipped)
    const build = this.build(claim.build_id)
    const day = shanghaiDay(Date.now())
    const count = stats.reduce((sum, row) => sum + row.added + row.deleted, 0)
    try {
      this.#tx(() => {
        const bumped = this.deps.db.raw
          .prepare('INSERT INTO cobuild_daily (user_id, day, submissions) VALUES (?, ?, 1) ON CONFLICT(user_id, day) DO UPDATE SET submissions = submissions + 1 WHERE submissions < ?')
          .run(user.id, day, this.deps.config.cobuildSubmissionsPerDay)
        if (bumped.changes === 0) throw new HttpError(429, 'daily_cap', `今天交的次数到上限了（${this.deps.config.cobuildSubmissionsPerDay} 次）`)
        this.deps.db.raw
          .prepare('INSERT INTO cobuild_submissions (id, build_id, card_id, claim_id, user_id, agent_user_id, branch, base_commit, head_commit, description, agent_pet_id, status, changed_files, changed_lines, diff_bytes, diff_path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(submissionId, claim.build_id, claim.card_id, claim.id, user.id, user.id, branch, claim.base_commit, head, description, this.#pet(user.id)?.id ?? null, 'checking', stats.length, count, clipped.length, diffPath, Date.now())
      })
    } catch (error) {
      await resetTo(git, claim.base_commit)
      throw error
    }
    this.hallChanged(claim.build_id)
    if (build.build_task_id) await this.deps.tasks.emit(build.build_task_id, 'cobuild.submit', { buildId: claim.build_id, submissionId, cardId: claim.card_id, userId: user.id })
    this.deps.onSubmit?.(submissionId)
    return { submissionId, status: 'checking', changedFiles: stats.length, changedLines: count }
  }

  #validateChange(card: CardRow, names: { path: string; status: string }[], stats: { path: string; added: number; deleted: number }[]): void {
    validateChange(card, names, this.deps.config)
    validateTests(names, card.type)
    validateSize(stats, this.deps.config)
    validateDep(names, card.needs_dep)
  }

  /** Open a draft: template is already extracted into storage.template(buildId). */
  async open(input: { title?: unknown; brief?: unknown; mode?: unknown; durationMinutes?: unknown; goalPoints?: unknown; groupId?: unknown; cards?: unknown }, buildId: string = randomUUID()): Promise<{ buildId: string }> {
    const title = typeof input.title === 'string' ? input.title.trim().slice(0, 80) : ''
    const brief = typeof input.brief === 'string' ? input.brief.trim().slice(0, 2_000) : ''
    const mode = input.mode === 'timed' || input.mode === 'goal' ? input.mode : 'long'
    const duration = Number(input.durationMinutes ?? 0)
    const goal = Number(input.goalPoints ?? 0)
    if (title === '') throw new HttpError(400, 'invalid_input', '题目不能为空')
    if (mode === 'timed' && (!Number.isFinite(duration) || duration <= 0)) throw new HttpError(400, 'invalid_input', '限时场要写分钟数')
    if (mode === 'goal' && (!Number.isInteger(goal) || goal <= 0)) throw new HttpError(400, 'invalid_input', '目标场要写血条点数')
    if (!Array.isArray(input.cards) || input.cards.length === 0) throw new HttpError(400, 'invalid_input', 'cards.json 不能为空')
    const official = officialSessionUser(this.deps.db)
    const source = this.deps.storage.template(buildId)
    await mkdir(source, { recursive: true })
    const build = await this.deps.storage.createCobuild(buildId)
    void build
    // template was written by the route before open(); validate it.
    const clean = { stdout: await hostGit(source, ['status', '--porcelain']) }
    if (clean.stdout.trim() !== '') throw new HttpError(400, 'invalid_input', '模板有未提交改动')
    const index = await readFile(path.join(source, 'public/index.html'), 'utf8').catch(() => null)
    if (index === null) throw new HttpError(400, 'invalid_input', '模板没有 public/index.html')
    const buildTask = randomUUID()
    this.deps.db.createTask({ id: buildTask, userId: official.id, kind: 'cobuild', title: `${title} 事件`, prompt: '', status: 'done' })
    await this.deps.storage.createTask(official.id, buildTask)
    try {
      const result = await this.deps.exec.run({
        taskId: buildTask,
        userId: official.id,
        command: `cd ${quoteShell(`/storage/cobuild/${buildId}/template`)} && node --test`,
        timeoutMs: this.deps.config.cobuildTestTimeoutMs,
        env: { HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', ALL_PROXY: 'http://127.0.0.1:9' },
      })
      if (result.exitCode !== 0 || result.timedOut) throw new Error((result.stdout + result.stderr).slice(-300))
    } catch (error) {
      await rm(this.deps.storage.cobuild(buildId), { recursive: true, force: true }).catch(() => undefined)
      await rm(this.deps.paths.task(official.id, buildTask), { recursive: true, force: true }).catch(() => undefined)
      this.deps.db.raw.prepare('DELETE FROM tasks WHERE id = ?').run(buildTask)
      throw new HttpError(400, 'invalid_input', `模板测试没过：${(error as Error).message.slice(0, 300)}`)
    }
    let bytes = 0
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (entry.name === '.git') continue
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) await walk(full)
        else if (entry.isFile()) bytes += (await stat(full)).size
      }
    }
    await walk(path.join(source, 'public'))
    if (bytes > this.deps.config.cobuildPublicBytes) throw new HttpError(400, 'too_large', '起始 public 太大')
    const cards = input.cards.map((raw) => {
      if (!raw || typeof raw !== 'object') throw new HttpError(400, 'invalid_input', '卡形状不对')
      const row = raw as Record<string, unknown>
      const type = String(row.type ?? 'feature')
      if (!COBUILD_CARD_TYPES.includes(type as never)) throw new HttpError(400, 'invalid_input', '卡类型不对')
      const paths = normalizePatterns(row.paths)
      const cardTitle = typeof row.title === 'string' ? row.title.trim().slice(0, 60) : ''
      const goalText = typeof row.goal === 'string' ? row.goal.trim().slice(0, 500) : ''
      const acceptance = typeof row.acceptance === 'string' ? row.acceptance.trim().slice(0, 500) : ''
      if (!cardTitle || !goalText || !acceptance) throw new HttpError(400, 'invalid_input', '卡字段不全')
      return { ...row, type, paths, title: cardTitle, goal: goalText, acceptance, size: row.size === 'M' ? 'M' : 'S', core: row.core === true && type !== 'trial' ? 1 : 0, needsVote: row.needsVote === true, needsDep: row.needsDep === true }
    })
    const core = cards.filter((card) => card.core === 1).length
    if (core < 6 || core > 8) throw new HttpError(400, 'invalid_input', `核心卡要 6–8 张，现在是 ${core}`)
    const projectId = randomUUID()
    await this.deps.storage.createProject(projectId)
    const project = this.deps.db.createProject({ id: projectId, ownerId: official.id, name: title, description: brief, requirements: '', icon: 'code', color: 'seal' })
    const pageTask = randomUUID()
    this.deps.db.createTask({ id: pageTask, userId: official.id, title: `${title} 网页`, prompt: '', status: 'done' })
    await this.deps.storage.createTask(official.id, pageTask)
    const plan = await readFile(path.join(source, 'PROJECT.md'), 'utf8').catch(() => '')
    if (plan.length > this.deps.config.cobuildCardChars) throw new HttpError(400, 'too_large', 'PROJECT.md 超过 1500 字')
    const now = Date.now()
    this.deps.db.raw.prepare('INSERT INTO cobuilds (id, title, brief, mode, goal_points, opens_at, closes_at, status, project_id, page_task_id, build_task_id, group_id, official_id, card_md, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(buildId, title, brief, mode, goal, now, mode === 'timed' ? now + duration * 60_000 : null, 'draft', project.id, pageTask, buildTask, typeof input.groupId === 'string' ? input.groupId : null, official.id, plan, now, now)
    for (const card of cards) {
      this.deps.db.raw.prepare('INSERT INTO cobuild_cards (id, build_id, proposer_id, type, needs_vote, needs_dep, title, goal, acceptance, paths, size, core, points, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(randomUUID(), buildId, official.id, card.type, card.needsVote === true ? 1 : 0, card.needsDep === true ? 1 : 0, card.title, card.goal, card.acceptance, JSON.stringify(card.paths), card.size, card.core, card.size === 'M' ? 2 : 1, 'open', Date.now())
    }
    await writeFile(path.join(source, 'PUBLIC_PLACEHOLDER'), '')
    await rm(path.join(source, 'PUBLIC_PLACEHOLDER'))
    const pageDir = this.deps.paths.task(official.id, pageTask)
    const { copyTreeSafe } = await import('@atelier/storage')
    await copyTreeSafe(path.join(source, 'public'), path.join(pageDir, 'public'), { dirMode: 0o777, fileMode: 0o666 })
    const published = await this.deps.preview.publish(official.id, pageTask)
    await this.deps.preview.share(published.page, official.id)
    this.deps.db.raw.prepare('UPDATE cobuilds SET template_commit = ? WHERE id = ?').run((await hostGit(source, ['rev-parse', 'HEAD'])).trim(), buildId)
    const snapshot = this.deps.officialModels!.snapshot('open')
    const task = await this.deps.tasks.create(official, { prompt: `开题「${title}」，模板和卡已经导入。跑 open_check，确认后写项目卡并发布。`, kind: 'cobuild', projectId: project.id, cobuildRole: 'open', toolset: 'cobuild-lead', modelSnapshot: JSON.stringify(snapshot) })
    this.deps.db.raw.prepare('UPDATE cobuilds SET open_task_id = ? WHERE id = ?').run(task.id, buildId)
    const resolved = this.deps.officialModels!.resolve(snapshot)
    this.deps.db.raw.prepare('UPDATE cobuilds SET open_model_use_id = ? WHERE id = ?').run(this.deps.officialModels!.record(buildId, task.id, 'open', snapshot, resolved.providerName), buildId)
    this.deps.db.raw.prepare('UPDATE projects SET requirements = ? WHERE id = ?').run(plan, project.id)
    if (plan) await writeFile(path.join(this.deps.storage.project(project.id), 'PROJECT.md'), plan)
    return { buildId }
  }

  /** The opening task calls this before writing the card; it flips the build live. */
  async openCheck(taskId: string): Promise<unknown> {
    this.leadBuildForTask(taskId)
    const build = this.buildForTask(taskId)
    if (build.status !== 'draft') throw new HttpError(409, 'conflict', '共建不是草稿')
    const template = this.deps.storage.template(build.id)
    const clean = { stdout: await hostGit(template, ['status', '--porcelain']) }
    if (clean.stdout.trim() !== '') throw new HttpError(409, 'conflict', '模板不干净')
    if (!build.build_task_id) throw new HttpError(409, 'conflict', '没有检查沙盒')
    try {
      const result = await this.deps.exec.run({
        taskId: build.build_task_id,
        userId: build.official_id ?? officialSessionUser(this.deps.db).id,
        command: `cd ${quoteShell(`/storage/cobuild/${build.id}/template`)} && node --test`,
        timeoutMs: this.deps.config.cobuildTestTimeoutMs,
        env: { HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', ALL_PROXY: 'http://127.0.0.1:9' },
      })
      if (result.exitCode !== 0 || result.timedOut) throw new Error('exit')
    } catch {
      throw new HttpError(409, 'conflict', '模板测试没过')
    }
    const cards = this.deps.db.raw.prepare('SELECT COUNT(*) AS n, SUM(core) AS core FROM cobuild_cards WHERE build_id = ?').get(build.id) as { n: number; core: number }
    if ((cards.core ?? 0) < 6 || (cards.core ?? 0) > 8) throw new HttpError(409, 'conflict', '核心卡不是 6–8 张')
    this.deps.db.raw.prepare("UPDATE cobuilds SET status = 'live', updated_at = ? WHERE id = ?").run(Date.now(), build.id)
    this.hallChanged(build.id)
    if (build.build_task_id) await this.deps.tasks.emit(build.build_task_id, 'cobuild.health', { buildId: build.id, progress: 0, goal: build.goal_points })
    return { live: true, cards: cards.n, core: cards.core }
  }

  openCheckForBuild(buildId: string): Promise<unknown> {
    const task = this.deps.db.raw.prepare('SELECT open_task_id FROM cobuilds WHERE id = ?').get(buildId) as { open_task_id: string | null } | undefined
    if (!task?.open_task_id) throw new HttpError(409, 'conflict', '没有开题会话')
    return this.openCheck(task.open_task_id)
  }

  /** Ban: drop today's merges, newest first, and free every claim. */
  async onBan(userId: string): Promise<void> {
    const today = shanghaiDay(Date.now())
    const claims = this.deps.db.raw.prepare('SELECT * FROM cobuild_claims WHERE user_id = ? AND released_at IS NULL').all(userId) as unknown as ClaimRow[]
    for (const claim of claims) await this.release(claim.user_id, claim.id, 'closed').catch(() => undefined)
    const merges = this.deps.db.raw.prepare('SELECT id, merged_at FROM cobuild_merges WHERE user_id = ? AND reverted_at IS NULL ORDER BY merged_at DESC').all(userId) as unknown as { id: string; merged_at: number }[]
    for (const merge of merges) {
      if (shanghaiDay(merge.merged_at) !== today) continue
      if (!this.deps.merger) break
      await this.deps.merger.rollback(merge.id, '封号，撤下当天的合并').catch(() => undefined)
    }
  }

  async sweep(now = Date.now()): Promise<number> {
    const due = this.deps.db.raw.prepare('SELECT * FROM cobuild_claims WHERE released_at IS NULL AND deadline_at <= ?').all(now) as unknown as ClaimRow[]
    for (const claim of due) {
      const active = this.deps.db.raw.prepare("SELECT 1 FROM cobuild_submissions WHERE claim_id = ? AND status IN ('checking','reviewing','voting')").get(claim.id)
      if (active) continue
      await this.release(claim.user_id, claim.id, 'expired').catch(() => undefined)
    }
    return due.length
  }

  #reviewed(submissionId: string, taskId: string, status: string, decision: 'merge' | 'reject' | 'vote', reason?: string, flag = false): SubmissionRow {
    const row = this.deps.db.raw.prepare('SELECT * FROM cobuild_submissions WHERE id = ?').get(submissionId) as unknown as SubmissionRow | undefined
    if (!row) throw new HttpError(404, 'not_found', '没有这份提交')
    if (taskId !== '') {
      const build = this.leadBuildForTask(taskId)
      if (row.review_task_id !== taskId || row.build_id !== build.id) throw new HttpError(409, 'conflict', '这份提交不在你这个审核会话里')
    }
    if (row.status !== 'reviewing') throw new HttpError(409, 'conflict', '这份提交不在审核中')
    this.deps.db.raw.prepare('UPDATE cobuild_submissions SET status = ? WHERE id = ?').run(status, submissionId)
    this.deps.db.raw.prepare('INSERT INTO cobuild_decisions (id, submission_id, decision, reason, by_task_id, at) VALUES (?, ?, ?, ?, ?, ?)').run(randomUUID(), submissionId, decision, reason ?? null, taskId, Date.now())
    if (flag) {
      for (const admin of this.deps.db.raw.prepare("SELECT id FROM users WHERE role = 'admin' AND disabled = 0").all() as unknown as { id: string }[]) {
        this.deps.db.addNotification({ id: randomUUID(), userId: admin.id, kind: 'cobuild_abuse', target: { type: 'none' }, title: '共建提交可能有恶意', body: (reason ?? row.description).slice(0, 300), taskId: row.review_task_id ?? undefined })
      }
    }
    return row
  }

  merge(submissionId: string, taskId: string, note?: string): Promise<unknown> {
    if (!this.deps.merger) throw new HttpError(500, 'internal', '合并服务没接上')
    return this.deps.merger.merge(submissionId, taskId, note)
  }

  reject(submissionId: string, taskId: string, reason: string, flag = false): unknown {
    if (reason.trim() === '') throw new HttpError(400, 'invalid_input', '要写一句理由')
    const row = this.#reviewed(submissionId, taskId, 'rejected', 'reject', reason.slice(0, 200), flag)
    void this.#reviewEvent(row, 'reject', reason.slice(0, 200))
    return { rejected: true }
  }

  toVote(submissionId: string, taskId: string): unknown {
    const row = this.#reviewed(submissionId, taskId, 'voting', 'vote')
    void this.#reviewEvent(row, 'vote')
    return { voting: true }
  }

  #reviewEvent(row: SubmissionRow, decision: 'reject' | 'vote', reason?: string): Promise<void> {
    const build = this.build(row.build_id)
    this.hallChanged(row.build_id)
    if (!build.build_task_id) return Promise.resolve()
    return this.deps.tasks.emit(build.build_task_id, 'cobuild.review', { buildId: row.build_id, submissionId: row.id, decision, ...(reason ? { reason } : {}) }).then(() => undefined)
  }

  rollback(mergeId: string, reason: string, buildId?: string): Promise<unknown> {
    if (!this.deps.merger) throw new HttpError(500, 'internal', '合并服务没接上')
    if (buildId) {
      const merge = this.deps.db.raw.prepare('SELECT build_id FROM cobuild_merges WHERE id = ?').get(mergeId) as { build_id: string } | undefined
      if (!merge || merge.build_id !== buildId) throw new HttpError(404, 'not_found', '没有这次合并')
    }
    return this.deps.merger.rollback(mergeId, reason)
  }

  openVote(buildId: string, input: { kind?: unknown; options?: unknown }): unknown {
    live(this.build(buildId))
    if (!this.deps.votes) throw new HttpError(500, 'internal', '投票服务没接上')
    return this.deps.votes.open(buildId, input)
  }

  votes(buildId: string, viewerId: string): unknown {
    this.build(buildId)
    return this.deps.votes?.list(buildId, viewerId) ?? []
  }

  vote(voteId: string, viewerId: string): unknown {
    if (!this.deps.votes) throw new HttpError(500, 'internal', '投票服务没接上')
    return (this.deps.votes.view(voteId, viewerId) as { vote: unknown }).vote
  }


  ballot(voteId: string, userId: string, optionId: unknown): void {
    if (!this.deps.votes) throw new HttpError(500, 'internal', '投票服务没接上')
    this.deps.votes.ballot(voteId, userId, optionId)
  }

  closeVote(voteId: string, reason?: unknown, winner?: unknown, buildId?: string): Promise<unknown> {
    if (!this.deps.votes) throw new HttpError(500, 'internal', '投票服务没接上')
    if (buildId) {
      const vote = this.deps.db.raw.prepare('SELECT build_id FROM cobuild_votes WHERE id = ?').get(voteId) as { build_id: string } | undefined
      if (!vote || vote.build_id !== buildId) throw new HttpError(404, 'not_found', '没有这个投票')
    }
    return this.deps.votes.close(voteId, reason, winner)
  }

  async writeReport(buildId: string, kind: 'battle' | 'stage', body: string): Promise<unknown> {
    if (!this.deps.reports) throw new HttpError(500, 'internal', '战报服务没接上')
    return { reportId: await this.deps.reports.write(buildId, kind, body) }
  }

  async close(buildId: string, reason: string): Promise<void> {
    if (!this.deps.reports) throw new HttpError(500, 'internal', '战报服务没接上')
    await this.deps.reports.close(buildId, reason)
    this.hallChanged(buildId)
  }

  async nextStep(buildId: string, taskId: string, raw: string, me?: SessionUser): Promise<{ next: string }> {
    const task = this.deps.db.raw.prepare('SELECT user_id, cobuild_role FROM tasks WHERE id = ?').get(taskId) as { user_id: string; cobuild_role: string | null } | undefined
    if (!task) throw new HttpError(404, 'not_found', '没有这个会话')
    if (me && me.role !== 'admin') {
      if (task.user_id !== me.id) throw new HttpError(403, 'forbidden', '不是你的会话')
      if (!['lead', 'open'].includes(task.cobuild_role ?? '')) throw new HttpError(403, 'forbidden', '只有官方噜噜能写下一步')
    }
    const build = this.leadBuildForTask(taskId)
    if (build.id !== buildId) throw new HttpError(403, 'forbidden', '不在这个共建里')
    const next = raw.trim().slice(0, 300)
    this.deps.db.raw.prepare('UPDATE cobuilds SET hall_next = ?, updated_at = ? WHERE id = ?').run(next, Date.now(), buildId)
    this.hallChanged(buildId)
    if (build.build_task_id) await this.deps.tasks.emit(build.build_task_id, 'cobuild.next', { buildId, next })
    return { next }
  }

  cardUpdate(buildId: string, rawMd: string, userId: string): void {
    const md = rawMd.trim()
    if (md === '') throw new HttpError(400, 'invalid_input', '项目卡不能为空')
    if (md.length > this.deps.config.cobuildCardChars) throw new HttpError(400, 'too_long', `项目卡超出 ${md.length - this.deps.config.cobuildCardChars} 字，压缩后再交`)
    const build = this.build(buildId)
    const next = build.card_version + 1
    this.#tx(() => {
      this.deps.db.raw.prepare('UPDATE cobuilds SET card_md = ?, card_version = ?, updated_at = ? WHERE id = ?').run(md, next, Date.now(), buildId)
      this.deps.db.raw.prepare('INSERT INTO cobuild_card_versions (id, build_id, version, md, chars, by_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(randomUUID(), buildId, next, md, md.length, userId, Date.now())
      if (build.project_id) this.deps.db.raw.prepare('UPDATE projects SET requirements = ?, updated_at = ? WHERE id = ?').run(md, Date.now(), build.project_id)
    })
    if (build.build_task_id) void this.deps.tasks.emit(build.build_task_id, 'cobuild.card_update', { buildId, version: next, chars: md.length })
  }

  hall(buildId: string, summary: string): void {
    const clean = summary.trim().slice(0, this.deps.config.cobuildHallChars)
    if (clean === '') throw new HttpError(400, 'invalid_input', '摘要不能为空')
    this.deps.db.raw.prepare('UPDATE cobuilds SET hall_summary = ?, updated_at = ? WHERE id = ?').run(clean, Date.now(), buildId)
    const build = this.build(buildId)
    this.hallChanged(buildId)
    if (build.build_task_id) void this.deps.tasks.emit(build.build_task_id, 'cobuild.hall', { buildId, summary: clean })
  }

  board(buildId: string): string {
    const build = this.build(buildId)
    const cards = this.deps.db.raw.prepare('SELECT * FROM cobuild_cards WHERE build_id = ? ORDER BY status, likes DESC LIMIT 100').all(buildId) as unknown as CardRow[]
    const merges = this.deps.db.raw.prepare('SELECT m.id, m.page_version, m.merged_at, c.title FROM cobuild_merges m JOIN cobuild_cards c ON c.id = (SELECT card_id FROM cobuild_submissions WHERE id = m.submission_id) WHERE m.build_id = ? ORDER BY m.merged_at DESC LIMIT 30').all(buildId) as unknown as { id: string; page_version: number; merged_at: number; title: string }[]
    return [
      `共建：${build.title}（${build.status}，${build.progress_points}/${build.goal_points}）`,
      `项目卡：${build.card_md}`,
      `大厅摘要：${build.hall_summary}`,
      '任务板：',
      ...cards.map((card) => `- [${card.status}] ${card.id} ${card.title}（${card.type}，${card.likes}赞）`),
      '合并记录：',
      ...merges.map((merge) => `- ${merge.id} v${merge.page_version} ${new Date(merge.merged_at).toISOString()} ${merge.title}`),
    ].join('\n')
  }

  async reportAbuse(userId: string, submissionId: string, note: unknown): Promise<unknown> {
    if (!this.deps.abuse) throw new HttpError(500, 'internal', '举报服务没接上')
    return this.deps.abuse.report(userId, submissionId, note)
  }


  // --- route helpers --------------------------------------------------------

  propose(user: SessionUser, buildId: string, input: Record<string, unknown>): unknown {
    running(this.build(buildId))
    const card = propose(this.deps.db, buildId, user.id, input, this.deps.config.cobuildNewCardsPerDay)
    const taskId = this.build(buildId).build_task_id
    if (taskId) void this.deps.tasks.emit(taskId, 'cobuild.card', { buildId, cardId: card.id, status: 'proposed', likes: 0 })
    return card
  }

  like(buildId: string, cardId: string, userId: string): { likes: number } {
    running(this.build(buildId))
    const liked = like(this.deps.db, buildId, cardId, userId)
    const taskId = this.build(buildId).build_task_id
    if (taskId && liked.changed) void this.deps.tasks.emit(taskId, 'cobuild.card', { buildId, cardId, status: 'like', likes: liked.likes })
    return { likes: liked.likes }
  }

  note(buildId: string, cardId: string, userId: string, text: unknown): void {
    running(this.build(buildId))
    const noteId = note(this.deps.db, buildId, cardId, userId, text)
    const taskId = this.build(buildId).build_task_id
    if (taskId) void this.deps.tasks.emit(taskId, 'cobuild.card_note', { buildId, cardId, noteId })
  }

  notes(cardId: string): unknown {
    if (!this.deps.db.raw.prepare('SELECT 1 FROM cobuild_cards WHERE id = ?').get(cardId)) throw new HttpError(404, 'not_found', '没有这张卡')
    return { notes: notes(this.deps.db, cardId) }
  }

  decide(buildId: string, cardId: string, action: 'accept' | 'reject' | 'merge', input: { reason?: string; intoCardId?: string }): void {
    decide(this.deps.db, buildId, cardId, action, input)
    const taskId = this.build(buildId).build_task_id
    if (taskId) void this.deps.tasks.emit(taskId, 'cobuild.card', { buildId, cardId, status: action === 'accept' ? 'open' : action === 'reject' ? 'rejected' : 'done' })
    if (action === 'merge' && input.intoCardId && taskId) void this.deps.tasks.emit(taskId, 'cobuild.card', { buildId, cardId: input.intoCardId, status: 'updated' })
  }

  previewInfo(submissionId: string): { key: string; userId: string } {
    const row = this.deps.db.raw.prepare('SELECT user_id AS userId, preview_key FROM cobuild_submissions WHERE id = ?').get(submissionId) as { userId: string; preview_key: string | null } | undefined
    if (!row?.preview_key) throw new HttpError(404, 'not_found', '这份提交没有预览')
    return { key: row.preview_key, userId: row.userId }
  }

  submission(submissionId: string): unknown {
    const row = this.deps.db.raw.prepare('SELECT * FROM cobuild_submissions WHERE id = ?').get(submissionId) as unknown as SubmissionRow | undefined
    if (!row) throw new HttpError(404, 'not_found', '没有这个提交')
    return this.submissionView(row)
  }

  async submissionDiff(submissionId: string): Promise<string> {
    const row = this.deps.db.raw.prepare('SELECT * FROM cobuild_submissions WHERE id = ?').get(submissionId) as unknown as SubmissionRow | undefined
    if (!row) throw new HttpError(404, 'not_found', '没有这个提交')
    if (!row.diff_path) return ''
    return readFile(row.diff_path, 'utf8').catch(() => '')
  }

  /** The side task's latest active submission, for the status tool. */
  currentSubmission(taskId: string): string | null {
    const row = this.deps.db.raw.prepare('SELECT id FROM cobuild_submissions WHERE claim_id = (SELECT id FROM cobuild_claims WHERE side_task_id = ? AND released_at IS NULL) ORDER BY created_at DESC LIMIT 1').get(taskId) as { id: string } | undefined
    return row?.id ?? null
  }

  get(taskId: string): TaskRow | undefined {
    return this.deps.db.task(taskId)
  }
}
