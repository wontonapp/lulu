#!/usr/bin/env node
// Read-only merge churn: for every merged PR in the window, count other PRs
// that were open at that moment and changed any of the same files. Overlap is
// the cheap signal for "this one now needs a rebase or conflict resolution";
// it does not run a merge. Usage: node scripts/merge-churn.mjs [--repo o/r] [--weeks 8] [--json]
import { execFileSync } from 'node:child_process'

const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`)
  return at < 0 ? fallback : process.argv[at + 1]
}
const repo = arg('repo', 'wontonapp/lulu')
const weeks = Number(arg('weeks', '8'))
const json = process.argv.includes('--json')
if (!repo) throw new Error('--repo 不能为空')
if (!Number.isInteger(weeks) || weeks <= 0) throw new Error('--weeks 必须是正整数')

function api(path) {
  const pages = JSON.parse(execFileSync('gh', ['api', '--paginate', '--slurp', '-H', 'Accept: application/vnd.github+json', path], { encoding: 'utf8' }) || '[]')
  return pages.flat()
}

const since = Date.now() - weeks * 7 * 24 * 3600 * 1000
const allPulls = api(`repos/${repo}/pulls?state=all&sort=created&direction=desc&per_page=100`)
const mergedPulls = allPulls
  .filter((pull) => pull.merged_at && Date.parse(pull.merged_at) >= since)
  .sort((a, b) => Date.parse(a.merged_at) - Date.parse(b.merged_at))

const files = new Map()
function changed(number) {
  if (!files.has(number)) files.set(number, new Set(api(`repos/${repo}/pulls/${number}/files?per_page=100`).map((file) => file.filename)))
  return files.get(number)
}

const weeksOut = new Map()
for (const merged of mergedPulls) {
  const at = Date.parse(merged.merged_at)
  const touched = changed(merged.number)
  let churn = 0
  for (const other of allPulls) {
    if (other.number === merged.number) continue
    const opened = Date.parse(other.created_at)
    const closed = other.closed_at ? Date.parse(other.closed_at) : Infinity
    if (opened > at || closed <= at) continue
    if ([...changed(other.number)].some((file) => touched.has(file))) churn += 1
  }
  const week = new Date(at - ((new Date(at).getUTCDay() + 6) % 7) * 86400000).toISOString().slice(0, 10)
  const row = weeksOut.get(week) ?? { week, merges: 0, churn: 0 }
  row.merges += 1
  row.churn += churn
  weeksOut.set(week, row)
}

const rows = [...weeksOut.values()].sort((a, b) => a.week.localeCompare(b.week))
const total = rows.reduce((sum, row) => sum + row.churn, 0)
const average = rows.length === 0 ? 0 : Math.round((total / rows.reduce((sum, row) => sum + row.merges, 0)) * 10) / 10
if (json) {
  console.log(JSON.stringify({ repo, weeks, merges: rows.reduce((sum, row) => sum + row.merges, 0), average, rows }, null, 2))
} else {
  console.log(`repo ${repo}, last ${weeks} weeks`)
  for (const row of rows) console.log(`${row.week}  merges=${row.merges}  churn=${row.churn}`)
  console.log(`average churn per merge: ${average}`)
  if (rows.reduce((sum, row) => sum + row.merges, 0) < 10) console.log('样本不够，等至少 10 次合并再看趋势。')
}
