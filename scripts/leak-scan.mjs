#!/usr/bin/env node
// Scanner behind scripts/leak-check.sh. Exit 0 = clean, 1 = hits, 2 = the scan
// itself failed. Prints only `<file>:<line>` (or `<commit>:<line>`).
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = (await git(['rev-parse', '--show-toplevel']).catch(() => null)) ?? process.cwd()
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'coverage', '.data', '.data-dev', 'data', 'secrets', 'shots', '.vite', 'dev-dist'])
const REPORT_FILES = new Set(['.git', 'leak-words.txt', 'local.env', 'magpie.env'])
const SKIP_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.ico', '.heic', '.gif', '.mp4', '.webm', '.woff', '.woff2', '.ttf', '.otf', '.zip', '.gz', '.tgz', '.pdf'])
const PUBLIC_DNS = new Set(['93.184.216.34', '1.1.1.1', '1.0.0.1', '8.8.8.8', '8.8.4.4', '223.5.5.5', '223.6.6.6', '119.29.29.29', '119.28.28.28'])
const PUBLIC_DNS6 = new Set(['2606:4700:4700::1111', '2001:4860:4860::8888'])

function fail(message) {
  process.stderr.write(`leak-scan: ${message}\n`)
  process.exit(2)
}

function git(args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-C', ROOT, ...args], { stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (chunk) => (out += chunk))
    child.stderr.on('data', (chunk) => (err += chunk))
    child.on('error', reject)
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(err.trim() || `git exited ${code}`))))
    child.stdin.end(input)
  })
}

const argv = process.argv.slice(2)
const wordsAt = argv.indexOf('--words')
if (wordsAt < 0 || !argv[wordsAt + 1]) fail('missing --words <file>')
const wordsFile = argv[wordsAt + 1]
argv.splice(wordsAt, 2)
const realMode = argv[0]
const arg = argv[1]

let words
try {
  words = (await readFile(wordsFile, 'utf8'))
    .split('\n')
    .map((line, index) => ({ pattern: line.trim(), line: index + 1 }))
    .filter(({ pattern }) => pattern && !pattern.startsWith('#'))
} catch (error) {
  fail(`cannot read word list ${wordsFile}: ${error.message}`)
}

const audited = new Map()
try {
  for (const line of (await readFile(path.join(HERE, 'leak-fixtures.txt'), 'utf8')).split('\n')) {
    const [hash, file] = line.trim().split(/\s+/, 2)
    if (hash && file) audited.set(file, hash)
  }
} catch (error) {
  fail(`cannot read ${path.join(HERE, 'leak-fixtures.txt')}: ${error.message}`)
}

const ip = (text) => {
  const parts = text.split('.').map(Number)
  if (parts.length !== 4 || parts.some((part) => part > 255)) return false
  const [a, b] = parts
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false
  if (a === 100 && b >= 64 && b <= 127) return false
  if (a === 169 && b === 254) return false
  if (a === 172 && b >= 16 && b <= 31) return false
  if (a === 192 && b === 168) return false
  if (a === 192 && b === 0 && (parts[2] === 0 || parts[2] === 2)) return false
  if (`${a}.${b}.` === '192.88.' && parts[2] === 99) return false
  if (a === 198 && (b === 18 || b === 19)) return false
  if (`${a}.${b}.` === '198.51.') return false
  if (`${a}.${b}.` === '203.0.' && parts[2] === 113) return false
  return !PUBLIC_DNS.has(text)
}

const emailOk = (address) => {
  const domain = address.slice(address.indexOf('@') + 1).toLowerCase()
  return !(
    domain.endsWith('.local') ||
    domain.endsWith('.test') ||
    domain.endsWith('.invalid') ||
    domain.endsWith('.wechat') ||
    domain.endsWith('.bot') ||
    domain === 'example.com' ||
    domain === 'example.org' ||
    domain === 'example.net' ||
    domain === 'users.noreply.github.com' ||
    domain === 'izs.me'
  )
}

const RULES = [
  { name: 'key', re: /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/g },
  {
    name: 'token',
    re: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9_-]{30,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,})\b/g,
  },
  {
    name: 'bare-token',
    re: /\b[A-Za-z0-9_-]{40,}\b/g,
    skipExt: ['.pem', '.svg'],
    ok: (value) => !value.startsWith('iVBOR') && /[A-Z]/.test(value) && /[a-z]/.test(value) && /[0-9]/.test(value),
  },
  { name: 'ipv4', re: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g, ok: ip },
  {
    name: 'ipv6',
    re: /(?<![0-9a-zA-Z:])(?=[0-9a-f:]*[a-f])(?:[0-9a-f]{1,4}:){2,7}[0-9a-f]{0,4}(?![0-9a-zA-Z:])/gi,
    ok: (value) => {
      const lower = value.toLowerCase()
      return !(lower === '::1' || lower === '::' || lower.startsWith('fe80') || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('::ffff') || lower.startsWith('2001:db8') || PUBLIC_DNS6.has(lower))
    },
  },
  { name: 'tsnet', re: /\.ts\.net\b/gi },
  {
    name: 'home',
    re: /(?:^|[^A-Za-z0-9_.-])\/(?:home|Users)\/[A-Za-z][A-Za-z0-9_.-]*/g,
    ok: (value) => !/\/(?:home|Users)\/agent(?:$|[^-_.A-Za-z0-9])/.test(value),
  },
  { name: 'winhome', re: /[A-Za-z]:\\Users\\[^\\\s]+\\/g },
  { name: 'email', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, ok: emailOk },
]
for (const { pattern, line } of words) {
  try {
    RULES.push({ name: 'word', re: new RegExp(pattern, 'gi') })
  } catch {
    fail(`词表第 ${line} 行无效`)
  }
}

if (process.env.LEAK_DEBUG) process.stderr.write(RULES.map((r) => `${r.name}:${r.re.source}`).join(`\n`) + `\n`)
const hits = []
let errors = 0
const report = (file, line) => hits.push(`${file}:${line}`)

function scanText(file, text, fullHash) {
  const lower = file.toLowerCase()
  const ext = path.extname(lower)
  for (const [index, raw] of text.split('\n').entries()) {
    if (!raw) continue
    const line = file === 'package-lock.json' || lower.endsWith('/package-lock.json')
      ? raw.replace(/"(?:integrity|resolved)": "[^"]*"/g, (all) => `${all.slice(0, all.indexOf(':'))}: ""`)
      : raw
    for (const rule of RULES) {
      if (rule.skipExt?.includes(ext)) continue
      for (const match of line.matchAll(rule.re)) {
        const value = match[0]
        if (rule.ok && !rule.ok(value)) continue
        if (rule.name === 'key' && audited.get(file) === fullHash) continue
        if (process.env.LEAK_DEBUG) process.stderr.write(`hit ${rule.name}: ${file}:${index + 1}\n`)
        report(file, index + 1)
        break
      }
    }
  }
}

async function scanFile(abs, rel) {
  const info = await stat(abs)
  if (!info.isFile()) return
  if (REPORT_FILES.has(path.basename(abs))) {
    report(rel, 1)
    return
  }
  if (SKIP_EXT.has(path.extname(abs).toLowerCase())) return
  const buffer = await readFile(abs).catch((error) => {
    process.stderr.write(`leak-scan: cannot read ${rel}: ${error.message}\n`)
    errors += 1
    return null
  })
  if (!buffer) return
  if (buffer.subarray(0, 8192).includes(0)) return
  scanText(rel, buffer.toString('utf8'), createHash('sha256').update(buffer).digest('hex'))
}

async function walk(dir, prefix = '') {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    process.stderr.write(`leak-scan: cannot list ${dir}: ${error.message}\n`)
    errors += 1
    return
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isSymbolicLink()) continue
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      await walk(path.join(dir, entry.name), rel)
    } else if (entry.isFile()) {
      await scanFile(path.join(dir, entry.name), rel)
    }
  }
}

async function extract(archive, into) {
  const lower = archive.toLowerCase()
  const args = lower.endsWith('.zip')
    ? ['unzip', ['-q', archive, '-d', into]]
    : lower.endsWith('.tar.gz') || lower.endsWith('.tgz')
      ? ['tar', ['-xzf', archive, '-C', into]]
      : lower.endsWith('.tar')
        ? ['tar', ['-xf', archive, '-C', into]]
        : null
  if (!args) fail(`unknown archive type: ${archive}`)
  await new Promise((resolve, reject) => {
    const child = spawn(args[0], args[1], { stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    child.stderr.on('data', (chunk) => (err += chunk))
    child.on('error', reject)
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim() || `exit ${code}`))))
  }).catch((error) => fail(`cannot extract ${archive}: ${error.message}`))
}

async function scanTree(targetPath) {
  const info = await stat(targetPath).catch(() => fail(`no such path: ${targetPath}`))
  if (info.isDirectory()) return walk(targetPath)
  const temp = await mkdtemp(path.join(os.tmpdir(), 'leak-scan-'))
  try {
    await extract(targetPath, temp)
    await walk(temp)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

async function scanRecords(records) {
  for (const record of records) scanText(record.file, record.text, '')
}

async function diff(range) {
  let text
  try {
    text = await git(['diff', '--unified=0', '--no-color', range, '--', '.'])
  } catch (error) {
    fail(`git diff failed: ${error.message}`)
  }
  const records = []
  let file = ''
  let line = 0
  for (const row of text.split('\n')) {
    if (row.startsWith('+++ b/')) {
      file = row.slice(6)
      continue
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(row)
    if (hunk) {
      line = Number(hunk[1])
      continue
    }
    if (!row.startsWith('+')) continue
    records.push({ file, line, text: row.slice(1) })
    line += 1
  }
  // Added lines carry their own number; scanText numbers from 1, so map back.
  for (const record of records) {
    const before = hits.length
    scanText(record.file, record.text)
    for (let i = before; i < hits.length; i += 1) hits[i] = `${record.file}:${record.line}`
  }
}

async function commits(range) {
  let text
  try {
    text = await git(['log', '--format=%H%x1f%an%x1f%ae%x1f%cn%x1f%ce%x1f%B%x1e', range])
  } catch (error) {
    fail(`git log failed: ${error.message}`)
  }
  for (const block of text.split('\x1e')) {
    const fields = block.split('\x1f')
    if (fields.length < 6) continue
    const [sha, ...rest] = fields
    const body = rest.pop()?.replace(/\r/g, '') ?? ''
    const labels = ['author', 'author-email', 'committer', 'committer-email']
    for (const [index, row] of rest.entries()) scanLabel(sha.trim(), labels[index], row)
    for (const [index, row] of body.split('\n').entries()) scanLabel(sha.trim(), String(index + 1), row)
  }
}

function scanLabel(sha, label, row) {
  if (process.env.LEAK_DEBUG) process.stderr.write(`label ${label}=${row}\n`)
  const before = hits.length
  scanText(sha, row, '')
  for (let i = before; i < hits.length; i += 1) hits[i] = `${sha}:${label}`
}

if (realMode === 'tree') await scanTree(path.resolve(arg ?? ROOT))
else if (realMode === 'diff' || realMode === 'commits') {
  if (!arg) fail('diff/commits need a revision range')
  if (realMode === 'diff') await diff(arg)
  else await commits(arg)
} else fail('usage: leak-scan.mjs tree [path|archive] --words <file> | diff|commits <range> --words <file>')

for (const hit of [...new Set(hits)].sort()) console.log(hit)
if (errors > 0) {
  process.stderr.write(`leak-scan: ${errors} file(s) could not be read\n`)
  process.exit(2)
}
process.exit(hits.length > 0 ? 1 : 0)
