import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { createLimit, type EventPayloads } from '@cellar/shared'

import type { ApiConfig } from '../config.js'
import type { Db } from '../db.js'
import type { ExecClient } from '../exec.js'
import type { Paths } from '../paths.js'
import type { PreviewPublisher } from '../preview.js'
import { officialSessionUser } from './official.js'
import type { OfficialModels } from './official-models.js'
import { parsePageManifest } from '../pages/manifest.js'
import type { CardRow } from './cards.js'
import type { Cobuild } from './service.js'
import { validateNetwork, validateTests } from './rules.js'
import { validateChange, validateDep, validateSize } from './service.js'
import { diffNames, diffNumstat, diffText, sandboxGit, symlinks } from './workspace.js'
import { reviewPrompt } from './prompts.js'

const quoteShell = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`

interface SubmissionRow {
  id: string
  build_id: string
  card_id: string
  claim_id: string
  user_id: string
  branch: string
  base_commit: string
  head_commit: string
  description: string
  status: string
  diff_path: string | null
  review_task_id: string | null
  preview_key: string | null
}

interface ChecksDeps {
  db: Db
  config: ApiConfig
  paths: Paths
  exec: ExecClient
  preview: PreviewPublisher
  cobuild: Cobuild
  official: OfficialModels
}

export class Checks {
  readonly #deps: ChecksDeps
  readonly #queue
  readonly #running = new Set<Promise<unknown>>()

  constructor(deps: ChecksDeps) {
    this.#deps = deps
    this.#queue = createLimit(deps.config.cobuildCheckConcurrency, 20, 120_000)
  }

  enqueue(submissionId: string): void {
    const run = this.#queue(() => this.#run(submissionId)).catch(async (error: unknown) => {
      // A runner can still be queued when the app closes in teardown.
      await this.#fail(submissionId, 'queue', (error as Error).message).catch(() => undefined)
    })
    this.#running.add(run)
    void run.finally(() => this.#running.delete(run))
  }

  /** Let queued and in-flight checks write their last rows before the DB closes. */
  async drain(ms = 3_000): Promise<void> {
    const timeout = Promise.withResolvers<void>()
    const timer = setTimeout(timeout.resolve, ms)
    await Promise.race([
      (async () => {
        while (this.#running.size > 0) await Promise.allSettled([...this.#running])
      })(),
      timeout.promise,
    ])
    clearTimeout(timer)
  }

  #row(id: string): SubmissionRow | undefined {
    // A queued check can land after the app closed the database.
    if (!this.#deps.db.open) return undefined
    return this.#deps.db.raw.prepare('SELECT * FROM cobuild_submissions WHERE id = ?').get(id) as unknown as SubmissionRow | undefined
  }

  async #event(buildId: string | undefined, kind: 'cobuild.check', payload: EventPayloads['cobuild.check']): Promise<void> {
    const build = buildId ? this.#deps.db.raw.prepare('SELECT build_task_id FROM cobuilds WHERE id = ?').get(buildId) as { build_task_id: string | null } | undefined : undefined
    if (build?.build_task_id) await this.#deps.cobuild.deps.tasks.emit(build.build_task_id, kind, payload)
  }

  async #step(row: SubmissionRow, step: string, work: () => Promise<string | null>, deadline = Number.POSITIVE_INFINITY): Promise<string | null> {
    await this.#event(row.build_id, 'cobuild.check', { buildId: row.build_id, submissionId: row.id, step, status: 'running' })
    const budgets: Record<string, number> = { scope: 30_000, size: 15_000, tests: 10_000, dep: 5_000, entry: 15_000, network: 5_000, publish: 60_000, test: this.#deps.config.cobuildTestTimeoutMs + 5_000, shot: this.#deps.config.cobuildShotTimeoutMs + 5_000 }
    const limit = Math.max(1_000, Math.min(budgets[step] ?? 30_000, deadline - Date.now()))
    const started = Date.now()
    const detail = await Promise.race([
      work(),
      new Promise<string>((resolve) => setTimeout(() => resolve(`超时（${Math.round(limit / 1_000)} 秒）`), limit)),
    ])
    const ms = Date.now() - started
    this.#deps.db.raw
      .prepare('INSERT INTO cobuild_checks (id, submission_id, step, status, detail, ms) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(submission_id, step) DO UPDATE SET status = excluded.status, detail = excluded.detail, ms = excluded.ms')
      .run(randomUUID(), row.id, step, detail === null ? 'pass' : 'fail', detail, ms)
    await this.#event(row.build_id, 'cobuild.check', { buildId: row.build_id, submissionId: row.id, step, status: detail === null ? 'pass' : 'fail', ...(detail ? { detail } : {}), ms })
    return detail
  }

  async #run(submissionId: string): Promise<void> {
    const row = this.#row(submissionId)
    if (!row || row.status !== 'checking') return
    const claim = this.#deps.db.raw.prepare('SELECT * FROM cobuild_claims WHERE id = ?').get(row.claim_id) as { user_id: string; side_task_id: string } | undefined
    const card = this.#deps.db.raw.prepare('SELECT * FROM cobuild_cards WHERE id = ?').get(row.card_id) as unknown as CardRow | undefined
    if (!claim || !card) return this.#fail(submissionId, 'setup', '卡或认领不见了')
    const taskDir = this.#deps.paths.task(claim.user_id, claim.side_task_id)
    const checkDir = path.join(taskDir, '.cobuild-check', submissionId)
    const tarPath = `${checkDir}.tar`
    let candidate: string | null = null
    let passed = true
    const deadline = Date.now() + this.#deps.config.cobuildCheckTimeoutMs + this.#deps.config.cobuildTestTimeoutMs + this.#deps.config.cobuildShotTimeoutMs
    try {
      const git = { exec: this.#deps.exec, taskId: claim.side_task_id, userId: claim.user_id }
      await rm(checkDir, { recursive: true, force: true })
      await mkdir(checkDir, { recursive: true })
      const checkRel = `.cobuild-check/${submissionId}`
      await sandboxGit(git, undefined, ['archive', '--format=tar', '-o', `/task/${checkRel}.tar`, row.head_commit], 120_000)
      await this.#deps.exec.run({ taskId: claim.side_task_id, userId: claim.user_id, command: `tar -xf ${quoteShell(`/task/${checkRel}.tar`)} -C ${quoteShell(`/task/${checkRel}`)} && chmod -R a+rX ${quoteShell(`/task/${checkRel}`)}`, timeoutMs: 120_000 })
      const names = await diffNames(git, row.base_commit, row.head_commit)
      const stats = await diffNumstat(git, row.base_commit, row.head_commit)
      const links = await symlinks(git, row.base_commit, row.head_commit)

      passed = (await this.#step(row, 'scope', async () => {
        try {
          if (links.length > 0) return `提交里有符号链接：${links.join('、')}`
          validateChange(card, names, this.#deps.config)
          return null
        } catch (error) {
          return (error as Error).message
        }
      }, deadline)) === null && passed

      passed = (await this.#step(row, 'tests', async () => {
        try {
          validateTests(names, card.type)
          return null
        } catch (error) {
          return (error as Error).message
        }
      }, deadline)) === null && passed

      passed = (await this.#step(row, 'size', async () => {
        try {
          validateSize(stats, this.#deps.config)
          return null
        } catch (error) {
          return (error as Error).message
        }
      }, deadline)) === null && passed

      passed = (await this.#step(row, 'dep', async () => {
        try {
          validateDep(names, card.needs_dep)
          return null
        } catch (error) {
          return (error as Error).message
        }
      }, deadline)) === null && passed

      passed = (await this.#step(row, 'entry', async () => {
        const index = await readFile(path.join(checkDir, 'public/index.html')).catch(() => null)
        if (!index) return '没有 public/index.html'
        const manifest = await readFile(path.join(checkDir, 'public/.artifact.json'), 'utf8').catch(() => null)
        if (manifest !== null) {
          const parsed = parsePageManifest(manifest)
          if (!parsed.ok) return parsed.error
        }
        return null
      }, deadline)) === null && passed

      passed = (await this.#step(row, 'network', async () => {
        const manifest = await readFile(path.join(checkDir, 'public/.artifact.json'), 'utf8').catch(() => null)
        if (manifest === null) return null
        let ports: unknown[] = []
        try {
          const parsed = JSON.parse(manifest) as { ports?: unknown }
          if (Array.isArray(parsed.ports)) ports = parsed.ports
        } catch {
          return null
        }
        try {
          validateNetwork(manifest, ports)
          return null
        } catch (error) {
          return (error as Error).message
        }
      }, deadline)) === null && passed

      if (passed) {
        passed = (await this.#step(row, 'test', async () => {
          const result = await this.#deps.exec.run({
            taskId: claim.side_task_id,
            userId: claim.user_id,
            command: 'node --test',
            cwd: `.cobuild-check/${submissionId}`,
            timeoutMs: this.#deps.config.cobuildTestTimeoutMs,
            env: { HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', ALL_PROXY: 'http://127.0.0.1:9', NO_PROXY: '', no_proxy: '', http_proxy: 'http://127.0.0.1:9', https_proxy: 'http://127.0.0.1:9', all_proxy: 'http://127.0.0.1:9' },
            signal: AbortSignal.timeout(this.#deps.config.cobuildCheckTimeoutMs),
          })
          if (result.exitCode === 0 && !result.timedOut) return null
          return `node --test 失败${result.timedOut ? '（超时）' : ''}：${(result.stdout + result.stderr).slice(-2_000)}`
        })) === null && passed

        if (passed) {
          let published: { key: string; url: string } | undefined
          passed = (await this.#step(row, 'publish', async () => {
            try {
              published = await this.#deps.preview.candidate(claim.user_id, row.build_id, row.id, path.join(checkDir, 'public'), this.#deps.config.cobuildPublicBytes)
              candidate = published.key
              this.#deps.db.raw.prepare('UPDATE cobuild_submissions SET preview_key = ? WHERE id = ?').run(published.key, row.id)
              return null
            } catch (error) {
              return (error as Error).message
            }
          }, deadline)) === null && passed
          if (passed && published) {
            const shot = await this.#shot(claim.side_task_id, claim.user_id, published.key)
            if (shot.error !== null) {
              await this.#deps.preview.dropCandidate(published.key).catch(() => undefined)
              this.#deps.db.raw.prepare('UPDATE cobuild_submissions SET preview_key = NULL WHERE id = ?').run(row.id)
              candidate = null
            }
            passed = (await this.#step(row, 'shot', async () => shot.error, deadline)) === null && passed
            if (passed && shot.png) {
              const shotPath = path.join(this.#deps.cobuild.deps.storage.cobuild(row.build_id), 'subs', `${row.id}.png`)
              await mkdir(path.dirname(shotPath), { recursive: true })
              await writeFile(shotPath, Buffer.from(shot.png, 'base64'))
              await this.#review(row, claim, card, shotPath, published.url)
            }
          }
        }
      }
      if (!passed) await this.#fail(row.id, 'check', '检查没过')
    } catch (error) {
      passed = false
      await this.#fail(row.id, 'internal', (error as Error).message)
    } finally {
      if (!passed && candidate) await this.#deps.preview.dropCandidate(candidate).catch(() => undefined)
      await rm(checkDir, { recursive: true, force: true }).catch(() => undefined)
      await rm(tarPath, { force: true }).catch(() => undefined)
      if (!passed && candidate) await this.#deps.preview.dropCandidate(candidate).catch(() => undefined)
    }
  }

  async #shot(taskId: string, userId: string, key: string): Promise<{ png?: string; error: string | null }> {
    try {
      const agentUrl = this.#deps.preview.candidateUrl(key, 'index.html', userId, this.#deps.config.previewAgentOrigin)
      await this.#deps.exec.browserAction(taskId, userId, 'open', { url: agentUrl }, AbortSignal.timeout(this.#deps.config.cobuildShotTimeoutMs))
      await this.#deps.exec.browserAction(taskId, userId, 'viewport', { width: 390, height: 844 })
      const metrics = await this.#deps.exec.browserAction<{ title: string; text: string; scrollWidth: number }>(taskId, userId, 'metrics', {})
      if (metrics.text.trim() === '' && metrics.title.trim() === '') return { error: '页面是空的' }
      if (metrics.scrollWidth > 390) return { error: `横向溢出 ${metrics.scrollWidth - 390} px` }
      const shot = await this.#deps.exec.browserAction<{ png: string }>(taskId, userId, 'screenshot', { fullPage: true })
      return { png: shot.png, error: null }
    } catch (error) {
      return { error: (error as Error).message.slice(0, 300) }
    }
  }

  async #review(row: SubmissionRow, claim: { user_id: string; side_task_id: string }, card: CardRow, shotPath: string, previewUrl: string): Promise<void> {
    const build = this.#deps.db.raw.prepare('SELECT * FROM cobuilds WHERE id = ?').get(row.build_id) as { title: string; project_id: string | null; card_md: string; build_task_id: string | null; official_id: string | null } | undefined
    if (!build) throw new Error('共建不见了')
    const snapshot = this.#deps.official.snapshot('review')
    const diff = await diffText({ exec: this.#deps.exec, taskId: claim.side_task_id, userId: claim.user_id }, row.base_commit, row.head_commit)
    const checks = this.#deps.db.raw.prepare('SELECT step, status, detail FROM cobuild_checks WHERE submission_id = ?').all(row.id) as unknown as { step: string; status: string; detail: string | null }[]
    const diffTextCut = diff.slice(0, this.#deps.config.cobuildDiffBytes)
    const prompt = reviewPrompt({
      card: { title: card.title, goal: card.goal, acceptance: card.acceptance, paths: card.paths, type: card.type },
      projectCard: build.card_md,
      description: row.description,
      diff: diffTextCut,
      checks: checks.map((check) => `${check.step}: ${check.status}${check.detail ? ` (${check.detail})` : ''}`).join('\n'),
      preview: previewUrl,
      vision: snapshot.supportsVision,
    })
    const official = officialSessionUser(this.#deps.db)
    let attachment: string | undefined
    if (snapshot.supportsVision) {
      const token = randomUUID()
      const staging = path.join(this.#deps.config.storageRoot, 'staging', official.id, token)
      await mkdir(staging, { recursive: true, mode: 0o777 })
      await writeFile(path.join(staging, 'preview.png'), await readFile(shotPath))
      attachment = `staging/${official.id}/${token}/preview.png`
    }
    const task = await this.#deps.cobuild.deps.tasks.create(official, {
      prompt,
      kind: 'cobuild',
      ...(build.project_id ? { projectId: build.project_id } : {}),
      cobuildRole: 'review',
      toolset: 'cobuild-review',
      modelSnapshot: JSON.stringify(snapshot),
      ...(attachment ? { attachments: [attachment] } : {}),
    })
    this.#deps.cobuild.deps.tasks.onSettled(task.id, (settled) => {
      if (settled.status !== 'failed') return
      const current = this.#row(row.id)
      if (current?.status !== 'reviewing') return
      void this.#fail(row.id, 'review', settled.error_message ?? '审核会话没跑起来')
    })
    const resolved = this.#deps.official.resolve(snapshot)
    this.#deps.official.record(row.build_id, task.id, 'review', snapshot, resolved.providerName)
    this.#deps.db.raw.prepare("UPDATE cobuild_submissions SET status = 'reviewing', review_task_id = ? WHERE id = ?").run(task.id, row.id)
    this.#deps.cobuild.hallChanged(row.build_id)
    if (build.build_task_id) {
      await this.#deps.cobuild.deps.tasks.emit(build.build_task_id, 'cobuild.preview', { buildId: row.build_id, submissionId: row.id, url: previewUrl, expiresAt: Date.now() + this.#deps.config.previewTtlSeconds * 1000, key: (this.#deps.db.raw.prepare('SELECT preview_key FROM cobuild_submissions WHERE id = ?').get(row.id) as { preview_key: string | null }).preview_key ?? '' })
    }
  }

  async #fail(submissionId: string, step: string, detail: string): Promise<void> {
    if (!this.#deps.db.open) return
    const row = this.#row(submissionId)
    if (!row) return
    const changed = this.#deps.db.raw.prepare("UPDATE cobuild_submissions SET status = 'check_failed', check_detail = ? WHERE id = ? AND status = 'checking'").run(detail.slice(0, 2_000), submissionId).changes
    this.#deps.db.raw.prepare('INSERT INTO cobuild_checks (id, submission_id, step, status, detail, ms) VALUES (?, ?, ?, ?, ?, 0) ON CONFLICT(submission_id, step) DO UPDATE SET status = excluded.status, detail = excluded.detail').run(randomUUID(), submissionId, step, 'fail', detail.slice(0, 2_000))
    if (changed > 0) {
      const proposer = this.#deps.db.raw.prepare('SELECT proposer_id FROM cobuild_cards WHERE id = ?').get(row.card_id) as { proposer_id: string } | undefined
      if (proposer) this.#deps.db.addNotification({ id: randomUUID(), userId: proposer.proposer_id, kind: 'cobuild_check_failed', target: { type: 'none' }, title: '共建提交检查没过', body: detail.slice(0, 300), taskId: row.review_task_id ?? undefined })
    }
    await this.#event(row.build_id, 'cobuild.check', { buildId: row.build_id, submissionId, step, status: 'fail', detail: detail.slice(0, 300) })
    this.#deps.cobuild.hallChanged(row.build_id)
  }
}
