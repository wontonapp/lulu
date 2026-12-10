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
const ROOT = ((await git(['rev-parse', '--show-toplevel']).catch(() => null)) || process.cwd()).trim()
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'coverage', '.data', '.data-dev', 'data', 'shots', '.vite', 'dev-dist', '.cache'])
const REPORT_FILES = new Set(['.git', 'leak-words.txt', 'local.env', 'magpie.env'])
const SKIP_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.ico', '.heic', '.gif', '.mp4', '.webm', '.woff', '.woff2', '.ttf', '.otf', '.zip', '.gz', '.tgz', '.pdf'])

function fail(message) {
  process.stderr.write(`leak-scan: ${message}\n`)
  process.exit(2)
}

function git(args, input, cwd = process.cwd()) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-C', cwd, ...args], { stdio: ['pipe', 'pipe', 'pipe'] })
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
let words = []
if (wordsAt >= 0) {
  if (!argv[wordsAt + 1]) fail('missing --words <file>')
  const wordsFile = argv[wordsAt + 1]
  argv.splice(wordsAt, 2)
  try {
    words = (await readFile(wordsFile, 'utf8'))
      .split('\n')
      .map((line, index) => ({ pattern: line.trim(), line: index + 1 }))
      .filter(({ pattern }) => pattern && !pattern.startsWith('#'))
  } catch (error) {
    fail(`cannot read word list ${wordsFile}: ${error.message}`)
  }
}
const realMode = argv[0]
const arg = argv[1]

const audited = new Map()
try {
  for (const line of (await readFile(path.join(HERE, 'leak-fixtures.txt'), 'utf8')).split('\n')) {
    const [hash, file] = line.trim().split(/\s+/, 2)
    if (hash && file) audited.set(file, hash)
  }
} catch (error) {
  fail(`cannot read ${path.join(HERE, 'leak-fixtures.txt')}: ${error.message}`)
}


// Reserved domains and the GitHub noreply address are safe; public-provider
// addresses are real mailboxes. A few exact test placeholders stay allowed.
const EXAMPLE_EMAILS = new Set(['a@qq.com', 'owner@qq.com', 'person@mail.qq.com', 'a@outlook.com'])
const emailOk = (address) => {
  if (EXAMPLE_EMAILS.has(address.toLowerCase())) return false
  const domain = address.slice(address.indexOf('@') + 1).toLowerCase()
  return !(
    domain.endsWith('.local') ||
    domain.endsWith('.test') ||
    domain.endsWith('.invalid') ||
    domain.endsWith('.bot') ||
    domain.endsWith('.wechat') ||
    domain === 'example.com' ||
    domain.endsWith('.example.com') ||
    domain === 'example.org' ||
    domain.endsWith('.example.org') ||
    domain === 'example.net' ||
    domain.endsWith('.example.net') ||
    domain === 'users.noreply.github.com' ||
    domain === 'izs.me'
  )
}

const EXAMPLE_PHONES = new Set(['13800138000', '13800001111'])
const EXAMPLE_IDS = new Set(['11010519491231002X'])
const assigned = (value) => value.slice(value.search(/[:=]/) + 1).trim().replace(/^["']/, '')

function passwordOk(value) {
  const scheme = value.indexOf('://')
  const bare = scheme < 0
  const authority = (bare ? value : value.slice(scheme + 3)).split(/[/?#]/)[0]
  const at = authority.indexOf('@')
  if (at < 0) return false
  const credentials = authority.slice(0, at)
  const colon = credentials.indexOf(':')
  if (colon < 0) return false
  const username = credentials.slice(0, colon)
  const pass = credentials.slice(colon + 1)
  const hostRaw = authority.slice(at + 1).toLowerCase()
  const cleanedHost = bare ? hostRaw.replace(/[.,;:!?。，！]+$/, '') : hostRaw
  const hasPort = /:\d+$/.test(cleanedHost)
  const host = cleanedHost.replace(/:\d+$/, '')
  const isIp = /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host)
  const validHost = bare
    ? host === 'localhost' ||
      isIp ||
      (/^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/.test(host) && /[a-z]/.test(host) && !/^v?\d+(?:\.\d+)+$/.test(host))
    : /^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/.test(host)
  const bracketHost = /^\[[0-9a-f:.]+(?:%[0-9a-z._-]+)?\]$/.test(host)
  const moreAt = authority.endsWith('@')
  if (
    bare &&
    !moreAt &&
    /^(?:mailto|sip|sips|xmpp|acct|email|from|author)$/i.test(username) &&
    /^[A-Za-z0-9._%+-]+$/.test(pass) &&
    !hasPort &&
    !isIp &&
    !bracketHost &&
    host.includes('.')
  ) return false
  if (bare && !moreAt && /^(?:[01]?\d|2[0-3])$/.test(username) && /^[0-5]\d$/.test(pass) && !hasPort && !isIp && !bracketHost) return false
  if (bare && !validHost && !moreAt && !bracketHost) return false
  const reserved =
    host === 'localhost' ||
    host === 'example.com' ||
    host.endsWith('.example.com') ||
    host === 'example.org' ||
    host.endsWith('.example.org') ||
    host === 'example.net' ||
    host.endsWith('.example.net') ||
    host.endsWith('.test') ||
    host.endsWith('.invalid')
  if (!moreAt && pass === 'pass' && validHost && reserved) return false
  if (!moreAt && pass.length < 2) return false
  return !(pass.includes('${') || pass.includes('%s') || /^\$[A-Za-z_]/.test(pass) || (!moreAt && /^<.*>$/.test(pass)))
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
  {
    name: 'password',
    // Env prefixes, camelCase and JSON string keys all keep the key; the
    // captured value must be a literal, not a reference or template.
    re: /(?:^|[^A-Za-z0-9])[A-Za-z0-9_-]*(?:password|passwd|pwd)["']?\s*[:=]\s*["']?([^:"'\s,}\)\]]+)/gi,
    ok: (value) => {
      const secret = assigned(value).replace(/[;,]+$/, '')
      if (secret.length < 6) return false
      if (/^(?:string|number|boolean|unknown|any|object|password|typeof|new|instanceof|undefined|null|true|false|async|await|void|correct)$/i.test(secret)) return false
      if (/[.(`]/.test(secret) || secret.startsWith('%s')) return false
      if (/^[a-z][A-Za-z]*$/.test(secret) && /[A-Z]/.test(secret)) return false
      if (/^[a-z0-9-]+$/i.test(secret) && (secret.includes('password') || /(?:^|-)(?:pass|pwd)(?:-|$)/.test(secret))) return false
      return !(/^\$\{|^\$[A-Za-z_]|^<|^process\.env\.|^replace[-_]?with|^changeme|^your[_-]/i.test(secret))
    },
  },
  {
    name: 'assignment',
    re: /(?:^|[^A-Za-z0-9])[A-Za-z0-9_-]*(?:api[_-]?key|access[_-]?key|secret(?:[_-]?key)?|token)["']?\s*[:=]\s*["']?([A-Za-z0-9+/_=.-]{16,})/gi,
    ok: (value) => {
      const secret = assigned(value)
      if (/^\$\{/.test(secret)) return false
      return secret.length >= 40 || (/[A-Z]/.test(secret) && /[a-z]/.test(secret) && /[0-9]/.test(secret)) || /^[0-9a-f]{24,32}$/.test(secret) || secret.includes('/')
    },
  },
  { name: 'url-password', re: /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]*:[^@\s/]+@(?:(?:\[[^\]\s]+\](?::\d+)?|[^\s"'`,;()[\]{}\\/?#<>@]+)@?|@)/gi, ok: passwordOk },
  { name: 'bare-password', re: /(?<!\/\/)(?<![A-Za-z0-9._/?-])[A-Za-z0-9._-]*:[^@\s/]+@(?:(?:\[[^\]\s]+\](?::\d+)?|[^\s"'`,;()[\]{}\\/?#<>@&|=*!]+)@?|@)/gi, ok: passwordOk },
  { name: 'email', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, ok: emailOk },
  { name: 'phone', re: /(?<!\d)1[3-9]\d{9}(?!\d)/g, ok: (value) => !EXAMPLE_PHONES.has(value) },
  { name: 'id-card', re: /(?<!\d)[1-9]\d{5}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g, ok: (value) => !EXAMPLE_IDS.has(value) },
]
for (const { pattern, line } of words) {
  try {
    RULES.push({ name: 'word', re: new RegExp(pattern, 'gi') })
  } catch {
    fail(`词表第 ${line} 行无效`)
  }
}

if (process.env.LEAK_DEBUG) process.stderr.write(RULES.map((r) => `${r.name}:${r.re.source}`).join(`\n`) + `\n`)
// Deliberately synthetic token in a unit test; it is not a real credential.
const SYNTHETIC_TOKENS = new Set(['Abcdefghijklmnop1234567890XyzABCDEFGHIJKL'])
const hits = []
let errors = 0
const report = (file, line) => hits.push(`${file}:${line}`)
const secretPath = (file) => /(?:^|\/)secrets\//.test(file)
let allSecrets = false
const trackedSecrets = new Set()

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
        // A 64-hex fingerprint can contain an 11-digit run that looks like a phone.
        if (rule.name === 'phone' && /^\s*"\d+":\s*"[0-9a-f]{64}"\s*,?\s*$/.test(line)) continue
        if (rule.name === 'bare-token' && (value.includes('@') || SYNTHETIC_TOKENS.has(value))) continue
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
      if (secretPath(rel)) { if (allSecrets || trackedSecrets.has(rel)) report(rel, 1) } else await scanFile(path.join(dir, entry.name), rel)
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
  if (info.isDirectory()) {
    // A git worktree has untracked runtime keys we must not read; archives and
    // plain directories contain only publishable files, so their secrets count.
    try {
      await git(['rev-parse', '--is-inside-work-tree'], undefined, targetPath)
      for (const file of (await git(['ls-files'], undefined, targetPath)).trim().split('\n')) {
        if (file && secretPath(file)) trackedSecrets.add(file)
      }
    } catch {
      allSecrets = true
    }
    return walk(targetPath)
  }
  allSecrets = true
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
  let paths
  try {
    paths = await git(['diff', '--name-only', '--diff-filter=ACMR', range, '--', '.'])
  } catch (error) {
    fail(`git diff failed: ${error.message}`)
  }
  for (const changed of paths.trim().split('\n')) if (changed && secretPath(changed)) hits.push(`${changed}:1`)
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
  const rangeParts = range.split(/\.{2,3}/)
  const endRev = range.includes('..') ? (rangeParts.pop() || 'HEAD') : null
  const hashes = new Map()
  for (const record of records) {
    if (secretPath(record.file)) { hits.push(`${record.file}:${record.line}`); continue }
    let fullHash = ''
    if (audited.has(record.file)) {
      if (!hashes.has(record.file)) {
        try {
          const body = endRev === null
            ? await readFile(path.join(ROOT, record.file))
            : await git(['show', `${endRev}:${record.file}`])
          hashes.set(record.file, createHash('sha256').update(body).digest('hex'))
        } catch {
          hashes.set(record.file, '')
        }
      }
      fullHash = hashes.get(record.file)
    }
    const before = hits.length
    scanText(record.file, record.text, fullHash)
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
} else fail('usage: leak-scan.mjs tree [path|archive] [--words <file>] | diff|commits <range> [--words <file>]')

for (const hit of [...new Set(hits)].sort()) console.log(hit)
if (errors > 0) {
  process.stderr.write(`leak-scan: ${errors} file(s) could not be read\n`)
  process.exit(2)
}
process.exit(hits.length > 0 ? 1 : 0)
