#!/usr/bin/env node
// Direct gateway probe, independent of Atelier: finds where the model channel
// starts refusing or stalling, and reports HTTP status, TTFT and total time.
// Uses the same key file the API uses; streams with max_tokens 16.
import fs from 'node:fs'
import path from 'node:path'

import { expandHome, localConfig } from './local-env.mjs'
import { median, outputDir, percentile, round, sleep } from './lib.mjs'

function getArg(name, fallback) {
  const at = process.argv.indexOf(`--${name}`)
  return at >= 0 && process.argv[at + 1] !== undefined ? process.argv[at + 1] : fallback
}

const local = localConfig()
const gateway = (process.env.GATEWAY ?? local.ATELIER_MODEL_BASE_URL).replace(/\/$/, '')
const model = getArg('model', local.ATELIER_MODEL)
const levels = getArg('levels', '1,5,10,20,30,40').split(',').map(Number)
const timeoutMs = Number(getArg('timeout-s', '120')) * 1_000
const key = fs.readFileSync(expandHome(local.ATELIER_MODEL_KEY_FILE), 'utf8').trim()
const outDir = outputDir('gateway')
const rounds = []

async function one() {
  const started = Date.now()
  const record = { startedAt: new Date(started).toISOString() }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(`${gateway}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: '用一句话说你好' }], max_tokens: 16, stream: true }),
      signal: controller.signal,
    })
    record.status = response.status
    if (!response.ok || !response.body) {
      record.error = (await response.text()).slice(0, 400)
      record.totalMs = Date.now() - started
      return record
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let sawToken = false
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      if (!sawToken && buffer.includes('data:')) {
        record.firstTokenMs = Date.now() - started
        sawToken = true
      }
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (data === '' || data === '[DONE]') continue
        try {
          const parsed = JSON.parse(data)
          if (parsed.error) record.error = JSON.stringify(parsed.error).slice(0, 400)
        } catch {
          // Partial frames are ignored.
        }
      }
    }
    record.totalMs = Date.now() - started
  } catch (error) {
    record.error = error instanceof Error ? error.message : String(error)
    record.totalMs = Date.now() - started
    if (controller.signal.aborted) record.timedOut = true
  } finally {
    clearTimeout(timer)
  }
  return record
}

for (const level of levels) {
  const records = await Promise.all(Array.from({ length: level }, () => one()))
  const statuses = {}
  for (const record of records) statuses[record.status ?? 'error'] = (statuses[record.status ?? 'error'] ?? 0) + 1
  const ttft = records.map((record) => record.firstTokenMs).filter((value) => value !== undefined)
  const totals = records.map((record) => record.totalMs).filter((value) => value !== undefined)
  const roundSummary = {
    level,
    at: new Date().toISOString(),
    ok: records.filter((record) => record.status === 200 && record.error === undefined).length,
    statuses,
    timedOut: records.filter((record) => record.timedOut).length,
    firstTokenMs: { p50: median(ttft), p90: percentile(ttft, 90) },
    totalMs: { p50: median(totals), p90: percentile(totals, 90) },
    errors: records.filter((record) => record.error).slice(0, 5).map((record) => ({ status: record.status, error: record.error })),
  }
  rounds.push(roundSummary)
  fs.writeFileSync(path.join(outDir, 'rounds.jsonl'), `${JSON.stringify({ ...roundSummary, records })}\n`, { flag: 'a' })
  console.log(`level ${level}: ok ${roundSummary.ok}/${level}, statuses ${JSON.stringify(statuses)}, ttft p50 ${fmt(roundSummary.firstTokenMs.p50)} p90 ${fmt(roundSummary.firstTokenMs.p90)}, timeout ${roundSummary.timedOut}`)
  if (roundSummary.errors.length > 0) console.log(`  errors: ${JSON.stringify(roundSummary.errors[0])}`)
  await sleep(15_000)
}

function fmt(ms) {
  return ms === null ? 'n/a' : `${round(ms / 1000)}s`
}

fs.writeFileSync(path.join(outDir, 'summary.json'), `${JSON.stringify({ gateway, model, levels, rounds }, null, 2)}\n`)
console.log(`results ${outDir}`)
