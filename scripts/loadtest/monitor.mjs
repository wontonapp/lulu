#!/usr/bin/env node
// Samples host, API, sandboxd and gateway state every 2 s into monitor.jsonl.
// Stop lines are evaluated here too; run.mjs reads its own samples so a slow
// sandboxd stats call can never delay the stop decision.
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'

import {
  apiHealth,
  apiMetrics,
  cpuTimes,
  diskFree,
  nowIso,
  readLoad,
  readProcMeminfo,
  round,
  sandboxStats,
  sleep,
  stopLineReasons,
} from './lib.mjs'

const outDir = process.argv[2]
if (!outDir) {
  console.error('usage: monitor.mjs <output-dir> [interval-ms]')
  process.exit(2)
}
const intervalMs = Number(process.argv[3] ?? 2_000)
const file = fs.createWriteStream(path.join(outDir, 'monitor.jsonl'), { flags: 'a' })

let previousCpu = cpuTimes()
function cpuPercent() {
  const now = cpuTimes()
  const totalDelta = now.total - previousCpu.total
  const idleDelta = now.idle - previousCpu.idle
  previousCpu = now
  if (totalDelta <= 0) return null
  return round((1 - idleDelta / totalDelta) * 100, 1)
}

// API cgroup accounting; the unit name is stable because up.sh writes it.
const uid = process.getuid?.() ?? 1000
function cgroup() {
  const unit = `/sys/fs/cgroup/user.slice/user-${uid}.slice/user@${uid}.service/app.slice/demo-atelier-api.service`
  try {
    return {
      memoryBytes: Number(fs.readFileSync(path.join(unit, 'memory.current'), 'utf8').trim()),
      cpuUsec: Number((fs.readFileSync(path.join(unit, 'cpu.stat'), 'utf8').match(/usage_usec (\d+)/) ?? [])[1] ?? 0),
      tasks: Number(fs.readFileSync(path.join(unit, 'pids.current'), 'utf8').trim()),
    }
  } catch {
    return null
  }
}

// Counts gateway-ish errors as the API logs them; inbound 429s are marked too.
const gateway = { lines: 0, status429: 0, modelErrors: 0, samples: [] }
const journal = spawn('journalctl', ['--user', '-u', 'demo-atelier-api', '-f', '-o', 'cat', '--since', 'now'], { stdio: ['ignore', 'pipe', 'ignore'] })
journal.stdout.setEncoding('utf8')
let journalBuffer = ''
journal.stdout.on('data', (chunk) => {
  journalBuffer += chunk
  let cut
  while ((cut = journalBuffer.indexOf('\n')) >= 0) {
    const line = journalBuffer.slice(0, cut)
    journalBuffer = journalBuffer.slice(cut + 1)
    gateway.lines += 1
    if (/"statusCode":429/.test(line)) gateway.status429 += 1
    if (/group\/main|openai|MODEL|ECONN|fetch failed|socket|timed out/i.test(line)) gateway.modelErrors += 1
    if (gateway.lines % 200 === 0) gateway.samples.push({ t: nowIso(), lines: gateway.lines })
  }
})

const stopFile = path.join(outDir, 'stop.json')
let stopped = false

let tick = 0
async function sample() {
  tick += 1
  const mem = readProcMeminfo()
  const load = readLoad()
  const entry = {
    t: nowIso(),
    cpuPercent: cpuPercent(),
    memTotalBytes: mem.total,
    memAvailableBytes: mem.available,
    load1: load.one,
    load5: load.five,
    diskFreeBytes: await diskFree(),
    cgroup: cgroup(),
    sandboxd: tick % 3 === 1 ? await sandboxStats() : null,
    health: await apiHealth(),
    metrics: await apiMetrics(),
    gateway: { ...gateway, samples: undefined },
  }
  const reasons = stopLineReasons(entry)
  entry.stopLines = reasons
  file.write(`${JSON.stringify(entry)}\n`)
  if (reasons.length > 0 && !stopped) {
    stopped = true
    fs.writeFileSync(stopFile, `${JSON.stringify({ t: nowIso(), reasons })}\n`)
    console.error(`stop line: ${reasons.join('; ')}`)
  }
}

process.on('SIGTERM', () => {
  journal.kill('SIGTERM')
  file.end(() => process.exit(0))
})
process.on('SIGINT', () => {
  journal.kill('SIGINT')
  file.end(() => process.exit(0))
})

console.error(`monitoring every ${intervalMs} ms into ${path.join(outDir, 'monitor.jsonl')}`)
for (;;) {
  await sample()
  await sleep(intervalMs)
}
