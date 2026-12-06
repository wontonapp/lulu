#!/usr/bin/env node
// Runs all five scenarios in order and prescribes a machine-readable summary.
import { spawn } from 'node:child_process'
import path from 'node:path'

const here = import.meta.dirname
const results = []
for (const scenario of [1, 2, 3, 4, 5]) {
  const started = Date.now()
  const code = await new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(here, 'run.mjs'), String(scenario)], { stdio: 'inherit' })
    child.on('exit', (status) => resolve(status ?? 1))
  })
  results.push({ scenario, code, seconds: Math.round((Date.now() - started) / 1000) })
  if (code !== 0) console.error(`scenario ${scenario} failed (${code})`)
}
console.log(JSON.stringify({ results }, null, 2))
process.exit(results.every((row) => row.code === 0) ? 0 : 1)
