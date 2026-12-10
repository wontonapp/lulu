#!/usr/bin/env node
// Endpoint latency bench for the R33 work: sequential requests, nearest-rank
// p50/p99, and the change in prepared statements reported by /metrics around
// each request (N+1 detector). Throwaway instance only.
//
//   node scripts/perf-bench.mjs --api http://127.0.0.1:3325 --cookie 'name=value' \
//     --task <heavy task id> --rounds <task id with many rounds> [--runs 30]
import { readFileSync, writeFileSync } from 'node:fs'

const args = new Map()
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i], process.argv[i + 1])
const api = (args.get('--api') ?? 'http://127.0.0.1:3325').replace(/\/$/, '')
const cookie = args.get('--cookie')
const runs = Number(args.get('--runs') ?? 30)
const out = args.get('--out')
const bench = JSON.parse(args.get('--bench') ?? '{}')
const heavy = bench.taskId
const rounds = bench.roundsTaskId
if (!cookie || !heavy || !rounds) throw new Error('--cookie, --bench (JSON with taskId and roundsTaskId) are required')

const headers = { cookie }

async function metrics() {
  const response = await fetch(`${api}/metrics`, { headers })
  return (await response.json()).dbStatements
}

async function once(path, { method = 'GET', body } = {}) {
  const before = await metrics()
  const started = performance.now()
  const response = await fetch(`${api}${path}`, { method, headers, ...(body ? { body } : {}) })
  const text = await response.text()
  const elapsed = performance.now() - started
  const after = await metrics()
  if (!response.ok) throw new Error(`${path} → ${response.status} ${text.slice(0, 120)}`)
  return { elapsed, statements: after - before, bytes: Buffer.byteLength(text) }
}

/** SSE: time to the first event and to the server closing the stream. */
async function events(path) {
  const before = await metrics()
  const started = performance.now()
  const response = await fetch(`${api}${path}`, { headers, signal: AbortSignal.timeout(3000) })
  if (!response.ok) throw new Error(`${path} → ${response.status}`)
  const decoder = new TextDecoder()
  let first = 0
  let bytes = 0
  try {
    for await (const chunk of response.body) {
      bytes += chunk.byteLength
      if (first === 0 && decoder.decode(chunk).includes('\ndata: ')) first = performance.now() - started
    }
  } catch {
    // No live event within the 3 s cap; the timing still counts.
  }
  const elapsed = performance.now() - started
  const after = await metrics()
  return { elapsed, first, statements: after - before, bytes }
}

const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]

const cases = [
  ['healthz', '/healthz'],
  ['agent', '/api/agent'],
  ['tasks-200', '/api/tasks?limit=200'],
  ['task-heavy', `/api/tasks/${heavy}`],
  ['task-history', `/api/tasks/${rounds}/history?limit=20`],
  ['task-events', `/api/tasks/${heavy}/events`, { until: true, runs: 5 }],
  ['notifications', '/api/notifications?limit=50'],
  ['agent-activity', '/api/agent/activity'],
  ['heartbeat', '/api/agent/heartbeat'],
  ['usage', '/api/usage?from=0'],
  ['mint-pets', '/api/mint/pets'],
  ['mint-credits', '/api/mint/credits'],
  ['mint-shop', '/api/mint/shop'],
  ['storage-usage', '/api/storage/usage'],
  ['auth-me', '/api/auth/me'],
  ['templates', '/api/templates'],
  ['projects', '/api/projects'],
  ['pages', '/api/pages'],
  ['schedules', '/api/schedules'],
  ['memories', '/api/memories?scope=about_me'],
]

const report = {}
for (const [name, path, options = {}] of cases) {
  const samples = []
  const caseRuns = options.runs ?? runs
  for (let index = 0; index < caseRuns + 3; index += 1) {
    const sample = options.until ? await events(`${path}?until=1`) : await once(path, options)
    if (index >= 3) samples.push(sample)
  }
  const elapsed = samples.map((sample) => sample.elapsed).sort((a, b) => a - b)
  const statements = samples.map((sample) => sample.statements).sort((a, b) => a - b)
  const bytes = samples.map((sample) => sample.bytes).sort((a, b) => a - b)
  report[name] = {
    p50: +percentile(elapsed, 50).toFixed(2),
    p99: +percentile(elapsed, 99).toFixed(2),
    max: +elapsed.at(-1).toFixed(2),
    statementsP50: percentile(statements, 50),
    statementsMax: statements.at(-1),
    bytesP50: percentile(bytes, 50),
  }
  if (options.until) {
    const first = samples.map((sample) => sample.first).filter((value) => value > 0).sort((a, b) => a - b)
    if (first.length > 0) report[name].firstEventP50 = +percentile(first, 50).toFixed(2)
  }
  console.log(name.padEnd(16), 'p50', report[name].p50, 'p99', report[name].p99, 'stmts', report[name].statementsP50, 'bytes', report[name].bytesP50)
}

if (out) writeFileSync(out, JSON.stringify(report, null, 1))
