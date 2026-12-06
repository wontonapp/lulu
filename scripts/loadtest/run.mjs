#!/usr/bin/env node
// A18 ladder: run each workload at 5, 10, 20, 30, 40 concurrent tasks and
// record success, latency, host/sandbox cost and gateway errors per level.
//
// Formal runs refuse to start before done-A17.txt exists (accounts rework and
// the per-user cap of 10 deployed). `--force` is only for practice.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn } from 'node:child_process'

import {
  PROMPTS,
  apiHealth,
  diskFree,
  ensureAccounts,
  loginAccount,
  median,
  nowIso,
  outputDir,
  percentile,
  readLoad,
  readProcMeminfo,
  repoRoot,
  round,
  runTask,
  sandboxStats,
  sleep,
  stopLineReasons,
  submitTask,
  watchTask,
} from './lib.mjs'

function arg(name, fallback) {
  const at = process.argv.indexOf(`--${name}`)
  return at >= 0 ? (process.argv[at + 1] ?? fallback) : fallback
}
function flag(name) {
  return process.argv.includes(`--${name}`)
}

const levels = arg('levels', '5,10,20,30,40').split(',').map(Number).filter((value) => value > 0)
const perUser = Number(arg('per-user', '10'))
const categories = arg('categories', 'chat,python,browser,mix').split(',').filter(Boolean)
const taskTimeoutMs = Number(arg('task-timeout-s', '480')) * 1_000
const cooldownS = Number(arg('cooldown-s', '60'))
const outDir = outputDir('ladder')
const monitorEnabled = !flag('no-monitor')
const force = flag('force')
const deleteTasks = !flag('keep-tasks')
const maxUsers = Math.max(...levels.map((level) => Math.ceil(level / perUser)))

const meta = {
  startedAt: nowIso(),
  host: os.hostname(),
  cpus: os.cpus().length,
  memTotalBytes: os.totalmem(),
  node: process.version,
  git: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot }).toString().trim(),
  doneA17: fs.existsSync(path.join(repoRoot, '../tasks/demo-1202/done-A17.txt')),
  levels,
  perUser,
  categories,
  taskTimeoutMs,
  outDir,
}
fs.writeFileSync(path.join(outDir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`)

if (!meta.doneA17 && !force) {
  console.error('done-A17.txt is missing; pass --force only for practice runs')
  process.exit(2)
}
if (!force) {
  const health = await apiHealth()
  const dbPath = path.join(repoRoot, 'data/atelier.db')
  const ownerRunning = Number(
    execFileSync('sqlite3', [dbPath, "select count(*) from tasks join users on users.id = tasks.user_id where users.username = 'demo-zhang' and tasks.status = 'running'"], { encoding: 'utf8' }).trim() || '0',
  )
  meta.ownerRunning = ownerRunning
  meta.allRunning = health?.running ?? null
  console.log(`preflight: health ${health?.status ?? 'down'}, all running ${health?.running ?? '?'}, demo-zhang running ${ownerRunning}`)
  if (ownerRunning > 0) console.log('owner is working: record it in the report and keep the cooldown long')
}

const monitor = monitorEnabled
  ? spawn(process.execPath, [path.join(import.meta.dirname, 'monitor.mjs'), outDir], { stdio: ['ignore', 'inherit', 'inherit'] })
  : null
process.on('exit', () => monitor?.kill('SIGTERM'))

const rounds = []
const roundsFile = fs.createWriteStream(path.join(outDir, 'rounds.jsonl'), { flags: 'a' })
let stopped = null

function systemSample() {
  const mem = readProcMeminfo()
  const load = readLoad()
  return { memAvailableBytes: mem.available, load1: load.one, diskFreeBytes: null }
}

async function currentSample() {
  const sample = systemSample()
  sample.diskFreeBytes = await diskFree()
  sample.health = await apiHealth()
  return sample
}

function stopNow(reasons, level, category) {
  if (stopped) return
  stopped = { t: nowIso(), reasons, level, category }
  fs.writeFileSync(path.join(outDir, 'stop.json'), `${JSON.stringify(stopped)}\n`)
  console.error(`STOP: ${reasons.join('; ')}`)
}

async function watchdog(breaker, isDone, level, category, activeTasks) {
  while (!isDone()) {
    const reasons = stopLineReasons(await currentSample())
    if (reasons.length > 0) {
      stopNow(reasons, level, category)
      breaker.abort()
      for (const task of activeTasks) {
        void task.client.request(`/api/tasks/${task.id}/stop`, { method: 'POST' }).catch(() => undefined)
      }
      return
    }
    await sleep(1_000)
  }
}

let currentLevel = 0
let currentCategory = ''

function promptFor(category, index) {
  if (category !== 'mix') return { kind: category, prompt: PROMPTS[category] }
  const slot = index % 10
  if (slot < 4) return { kind: 'chat', prompt: PROMPTS.chat }
  if (slot < 7) return { kind: 'python', prompt: PROMPTS.python }
  return { kind: 'browser', prompt: PROMPTS.browser }
}


async function runRound(category, level, accounts, clients) {
  const breaker = new AbortController()
  const users = Math.max(1, Math.ceil(level / perUser))
  const startedAt = nowIso()
  const start = Date.now()
  const records = []
  const activeTasks = []
  let done = false
  const guard = watchdog(breaker, () => done, level, category, activeTasks)

  const jobs = []
  for (let index = 0; index < level; index += 1) {
    const account = accounts[index % users]
    const client = clients.get(account.username)
    const { kind, prompt } = promptFor(category, index)
    const sink = { kind, prompt, tSubmitMs: Date.now(), client }
    const job = (async () => {
      try {
        const submitted = await submitTask(client, prompt)
        sink.taskId = submitted.id
        activeTasks.push({ client, id: submitted.id })
        sink.queueStatus = submitted.status
        const result = await watchTask(client, submitted.id, sink, taskTimeoutMs, breaker.signal)
        result.totalMs = Date.now() - sink.tSubmitMs
        records.push(result)
        const at = activeTasks.findIndex((task) => task.id === submitted.id)
        if (at >= 0) activeTasks.splice(at, 1)
      } catch (error) {
        sink.sseError = error instanceof Error ? error.message : String(error)
        sink.status = sink.status ?? 'submit_failed'
        sink.totalMs = Date.now() - sink.tSubmitMs
        records.push(sink)
      }
    })()
    jobs.push(job)
    await sleep(100)
    if (stopped) break
  }
  await Promise.allSettled(jobs)
  done = true
  await guard
  breaker.abort()
  const durationMs = Date.now() - start
  // Timed-out and waiting tasks keep running/paused sandboxes; stop them so
  // the next level starts from the same baseline instead of a full container
  // cap and a saturated API.
  const keep = new Set(['done', 'failed', 'cancelled'])
  await Promise_allSettledStops(records, keep)
  if (deleteTasks) {
    // Cancelling a waiting task does not destroy its paused sandbox, and paused
    // containers keep counting against the container cap for 15 minutes. Task
    // deletion destroys the sandbox at once; the result files keep the data.
    await Promise.allSettled(
      records
        .filter((record) => record.taskId && record.client)
        .map((record) => record.client.request(`/api/tasks/${record.taskId}`, { method: 'DELETE' })),
    )
  }

  const byKind = {}
  for (const record of records) {
    const bucket = (byKind[record.kind] ??= { total: 0, done: 0, failed: 0, waiting: 0, timedOut: 0, stopped: 0, tokenMs: [], totalMs: [], modelErrorTasks: 0, quotaTasks: 0 })
    bucket.total += 1
    if (record.status === 'done') bucket.done += 1
    else if (record.status === 'waiting_user') bucket.waiting += 1
    else if (record.status === 'failed') bucket.failed += 1
    if (record.timedOut) bucket.timedOut += 1
    if (record.status === 'stopped_by_test') bucket.stopped += 1
    if (record.tFirstTokenMs !== undefined) bucket.tokenMs.push(record.tFirstTokenMs)
    if (record.status === 'done' && record.totalMs !== undefined) bucket.totalMs.push(record.totalMs)
    if (record.modelErrors > 0) bucket.modelErrorTasks += 1
    if ((record.errorCategories?.quota_exceeded ?? 0) > 0 || (record.errorCategories?.sandbox_unavailable ?? 0) > 0) bucket.quotaTasks += 1
  }

  const stats = await sandboxStats()
  const summary = {
    category,
    level,
    startedAt,
    durationMs,
    users,
    launched: records.length,
    completed: records.filter((record) => record.status !== 'running').length,
    done: records.filter((record) => record.status === 'done').length,
    failed: records.filter((record) => record.status === 'failed').length,
    waiting: records.filter((record) => record.status === 'waiting_user').length,
    timedOut: records.filter((record) => record.timedOut).length,
    stopped: records.filter((record) => record.status === 'stopped_by_test').length,
    stop: stopped,
    byKind: Object.fromEntries(
      Object.entries(byKind).map(([kind, bucket]) => [
        kind,
        {
          total: bucket.total,
          done: bucket.done,
          failed: bucket.failed,
          waiting: bucket.waiting,
          timedOut: bucket.timedOut,
          stopped: bucket.stopped,
          firstTokenMs: { p50: median(bucket.tokenMs), p90: percentile(bucket.tokenMs, 90) },
          totalMs: { p50: median(bucket.totalMs), p90: percentile(bucket.totalMs, 90) },
          modelErrorTasks: bucket.modelErrorTasks,
          quotaTasks: bucket.quotaTasks,
        },
      ]),
    ),
    sandboxes: stats
      ? {
          count: stats.sandboxes.length,
          used: stats.pool.used,
          queue: stats.pool.queue,
          peakMemoryBytes: Math.max(0, ...stats.sandboxes.map((sandbox) => sandbox.memoryBytes)),
          totalMemoryBytes: stats.sandboxes.reduce((sum, sandbox) => sum + sandbox.memoryBytes, 0),
          hostAvailableBytes: stats.host.memAvailableBytes,
          hostLoad1: stats.host.load1,
        }
      : null,
    records,
  }

  fs.writeFileSync(path.join(outDir, `round-${category}-${level}.json`), `${JSON.stringify(summary, null, 2)}\n`)
  roundsFile.write(`${JSON.stringify({ ...summary, records: undefined })}\n`)
  rounds.push(summary)
  writeSummary()
  printRound(summary)
}

function printRound(summary) {
  const lines = [`${summary.category} @ ${summary.level}: launched ${summary.launched}, done ${summary.done}, failed ${summary.failed}, timeout ${summary.timedOut}, ${(summary.durationMs / 1000).toFixed(0)}s`]
  for (const [kind, bucket] of Object.entries(summary.byKind)) {
    lines.push(`  ${kind}: done ${bucket.done}/${bucket.total}, first-token p50 ${fmt(bucket.firstTokenMs.p50)} p90 ${fmt(bucket.firstTokenMs.p90)}, total p50 ${fmt(bucket.totalMs.p50)}, model-error tasks ${bucket.modelErrorTasks}, quota/unavailable tasks ${bucket.quotaTasks}`)
  }
  if (summary.sandboxes) lines.push(`  sandboxes ${summary.sandboxes.count}, mem used ${gb(summary.sandboxes.totalMemoryBytes)} GiB, host avail ${gb(summary.sandboxes.hostAvailableBytes)} GiB, load1 ${summary.sandboxes.hostLoad1}`)
  console.log(lines.join('\n'))
}

function fmt(ms) {
  return ms === null || ms === undefined ? 'n/a' : `${Math.round(ms / 100) / 10}s`
}
function gb(bytes) {
  return (bytes / 2 ** 30).toFixed(1)
}

function writeSummary() {
  const header = [
    '# A18 ladder results',
    '',
    `started ${meta.startedAt}, git ${meta.git.slice(0, 8)}, host ${meta.host}, ${meta.cpus} cpus, done-A17 ${meta.doneA17}`,
    '',
    '| category | level | launched | done | failed | timeout | first token p50/p90 | total p50/p90 (done) | model-error tasks | quota tasks | sandboxes peak mem GiB | level s |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ]
  for (const summary of rounds) {
    const all = summary.byKind
    const tokenTimes = []
    const totals = []
    let modelErrorTasks = 0
    let quotaTasks = 0
    for (const bucket of Object.values(all)) {
      if (bucket.firstTokenMs.p50 !== null) tokenTimes.push(bucket.firstTokenMs.p50)
      if (bucket.totalMs.p50 !== null) totals.push(bucket.totalMs.p50)
      modelErrorTasks += bucket.modelErrorTasks
      quotaTasks += bucket.quotaTasks
    }
    header.push(
      `| ${summary.category} | ${summary.level} | ${summary.launched} | ${summary.done} | ${summary.failed} | ${summary.timedOut} | ${fmt(median(tokenTimes))} / ${fmt(percentile(tokenTimes, 90))} | ${fmt(median(totals))} / ${fmt(percentile(totals, 90))} | ${modelErrorTasks} | ${quotaTasks} | ${summary.sandboxes ? gb(summary.sandboxes.totalMemoryBytes) : 'n/a'} | ${(summary.durationMs / 1000).toFixed(0)} |`,
    )
  }
  fs.writeFileSync(path.join(outDir, 'summary.md'), `${header.join('\n')}\n`)
}

async function Promise_allSettledStops(records, keep) {
  await Promise.allSettled(
    records
      .filter((record) => !keep.has(record.status) && record.taskId && record.client)
      .map((record) => record.client.request(`/api/tasks/${record.taskId}/stop`, { method: 'POST' })),
  )
}

async function cooldown() {
  const until = Date.now() + Math.max(cooldownS, 0) * 1_000
  console.log(`cooldown ${cooldownS}s (waits for sandboxes and load to fall)`)
  while (Date.now() < until) {
    if (stopped) return
    const stats = await sandboxStats()
    const live = stats?.sandboxes.length ?? 0
    const load = readLoad().one
    if (live <= 2 && load < 30) break
    await sleep(5_000)
  }
  await sleep(5_000)
}

const accounts = await ensureAccounts(maxUsers)
const clients = new Map()
for (const entry of accounts.slice(0, maxUsers)) {
  const { client } = await loginAccount(entry)
  clients.set(entry.username, client)
}
console.log(`${accounts.length} accounts ready (${accounts.slice(0, maxUsers).map((entry) => entry.username).join(', ')})`)

const initial = await currentSample()
const initialReasons = stopLineReasons(initial)
if (initialReasons.length > 0) {
  stopped = { t: nowIso(), reasons: initialReasons, level: 0, category: 'preflight' }
} else {
  for (const category of categories) {
    for (const level of levels) {
      currentCategory = category
      currentLevel = level
      await runRound(category, level, accounts, clients)
      if (stopped) break
      await cooldown()
      if (stopped) break
    }
    if (stopped) break
  }
}

writeSummary()
fs.writeFileSync(path.join(outDir, 'final.json'), `${JSON.stringify({ ...meta, stopped, rounds: rounds.map((summary) => ({ ...summary, records: undefined })) }, null, 2)}\n`)
monitor?.kill('SIGTERM')
console.log(`\nresults: ${outDir}`)
if (stopped) console.log(`stopped: ${stopped.reasons.join('; ')}`)
process.exit(stopped ? 3 : 0)
