#!/usr/bin/env node
// Profiles exactly one task on every layer so later ladder numbers have a
// per-agent baseline: API cgroup CPU/memory, sandbox container CPU/memory,
// disk deltas per task/home/artifacts, host memory/load and model timings.
// Never runs in parallel with the ladder.
import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import {
  PROMPTS,
  accountPassword,
  apiHealth,
  loginAccount,
  nowIso,
  outputDir,
  readLoad,
  readProcMeminfo,
  round,
  sandboxStats,
  sleep,
  submitTask,
  watchTask,
} from './lib.mjs'

const run = promisify(execFile)
function getArg(name, fallback) {
  const at = process.argv.indexOf(`--${name}`)
  return at >= 0 && process.argv[at + 1] !== undefined ? process.argv[at + 1] : fallback
}

const kind = getArg('kind', 'python')
const username = getArg('user', 'demo-li')
const prompt = PROMPTS[kind] ?? PROMPTS.python
const outDir = outputDir(`single-${kind}`)
const meta = { kind, username, prompt, startedAt: nowIso(), outDir }
fs.writeFileSync(path.join(outDir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`)

const uid = process.getuid?.() ?? 1000
const cgroupRoot = `/sys/fs/cgroup/user.slice/user-${uid}.slice/user@${uid}.service/app.slice/demo-atelier-api.service`

function cgroup() {
  try {
    const memoryBytes = Number(fs.readFileSync(path.join(cgroupRoot, 'memory.current'), 'utf8').trim())
    const stat = fs.readFileSync(path.join(cgroupRoot, 'cpu.stat'), 'utf8')
    const cpuUsec = Number((stat.match(/usage_usec (\d+)/) ?? [])[1] ?? 0)
    return { memoryBytes, cpuUsec }
  } catch {
    return null
  }
}

async function du(target) {
  try {
    const { stdout } = await run('du', ['-sb', target])
    return Number(stdout.split('\t')[0])
  } catch {
    return null
  }
}

const { client, user } = await loginAccount({ username, password: accountPassword(username) })
const userId = user.id
const userRoot = path.join(process.cwd(), 'data/storage/users', userId)
const home = path.join(userRoot, 'home')

const baseline = {
  t: nowIso(),
  cgroup: cgroup(),
  homeBytes: await du(home),
  memAvailableBytes: readProcMeminfo().available,
  load1: readLoad().one,
}

const sink = { kind, prompt, tSubmitMs: Date.now() }
const start = Date.now()
const submitted = await submitTask(client, prompt)
const taskId = submitted.id
const taskDir = path.join(userRoot, 'tasks', taskId)
const artifactDir = path.join(process.cwd(), 'data/artifacts', taskId)
const eventFile = path.join(process.cwd(), 'data/events', `${taskId}.jsonl`)

const abort = new AbortController()
const samples = []
let running = true
const sampler = (async () => {
  while (running) {
    const stats = await sandboxStats()
    const mine = stats?.sandboxes.filter((sandbox) => sandbox.taskId === taskId) ?? []
    samples.push({
      t: nowIso(),
      cgroup: cgroup(),
      hostMemAvailableBytes: readProcMeminfo().available,
      load1: readLoad().one,
      containers: mine.map((sandbox) => ({
        tier: sandbox.tier,
        state: sandbox.state,
        cpuPercent: sandbox.cpuPercent,
        memoryBytes: sandbox.memoryBytes,
      })),
    })
    await sleep(500)
  }
})()

const watch = await watchTask(client, taskId, sink, 10 * 60_000, abort.signal)
const totalMs = Date.now() - start
running = false
await sampler

// Give the destroy path a moment, then measure the leftovers.
await sleep(3_000)
const stats = await sandboxStats()
const leftovers = stats?.sandboxes.filter((sandbox) => sandbox.taskId === taskId) ?? []
const finalHomeBytes = await du(home)
const taskBytes = await du(taskDir)
const artifactBytes = await du(artifactDir)
const eventBytes = fs.existsSync(eventFile) ? fs.statSync(eventFile).size : 0

const peak = (values) => Math.max(0, ...values)
const containersEver = samples.flatMap((sample) => sample.containers)
const summary = {
  ...meta,
  taskId,
  status: watch.status,
  detail: watch.detail ?? null,
  sseError: watch.sseError ?? null,
  timedOut: watch.timedOut ?? false,
  totalMs,
  firstTokenMs: watch.tFirstTokenMs ?? null,
  tokens: watch.tokens,
  chars: watch.chars,
  toolCalls: watch.toolCalls,
  toolErrors: watch.toolErrors,
  errorCategories: watch.errorCategories,
  usage: watch.usage,
  health: await apiHealth(),
  peakApiMemoryBytes: peak(samples.map((sample) => sample.cgroup?.memoryBytes ?? 0)),
  apiCpuUsec: (samples.at(-1)?.cgroup?.cpuUsec ?? 0) - (baseline.cgroup?.cpuUsec ?? 0),
  peakContainerMemoryBytes: peak(containersEver.map((container) => container.memoryBytes)),
  peakContainerCpuPercent: peak(containersEver.map((container) => container.cpuPercent)),
  tiers: [...new Set(containersEver.map((container) => container.tier))],
  sandboxSamples: samples.filter((sample) => sample.containers.length > 0).length,
  minHostAvailableBytes: Math.min(...samples.map((sample) => sample.hostMemAvailableBytes)),
  peakLoad1: peak(samples.map((sample) => sample.load1)),
  disk: {
    baselineHomeBytes: baseline.homeBytes,
    finalHomeBytes,
    homeDeltaBytes: baseline.homeBytes === null || finalHomeBytes === null ? null : finalHomeBytes - baseline.homeBytes,
    taskBytes,
    artifactBytes,
    eventBytes,
  },
  leftovers: leftovers.map((sandbox) => ({ tier: sandbox.tier, state: sandbox.state, memoryBytes: sandbox.memoryBytes })),
}

fs.writeFileSync(path.join(outDir, 'samples.jsonl'), `${samples.map((sample) => JSON.stringify(sample)).join('\n')}\n`)
fs.writeFileSync(path.join(outDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`)
console.log(
  [
    `kind ${kind} task ${taskId} status ${summary.status} total ${(totalMs / 1000).toFixed(1)}s first-token ${summary.firstTokenMs ?? 'n/a'}ms`,
    `api peak mem ${round((summary.peakApiMemoryBytes ?? 0) / 2 ** 20)} MiB, cpu ${round(summary.apiCpuUsec / 1000)} ms`,
    `container peak mem ${round((summary.peakContainerMemoryBytes ?? 0) / 2 ** 20)} MiB, cpu ${summary.peakContainerCpuPercent ?? 0}%`,
    `task disk ${taskBytes} B, artifacts ${artifactBytes} B, events ${eventBytes} B, home delta ${summary.disk.homeDeltaBytes} B`,
    `leftover sandboxes ${summary.leftovers.length}`,
    `results ${outDir}`,
  ].join('\n'),
)
