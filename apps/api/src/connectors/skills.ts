import { execFile } from 'node:child_process'
import { lstat, mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import type { ApiConfig } from '../config.js'
import { resolveFetchTarget } from '../fetch-target.js'
import { WebhookError } from '../webhook.js'
import type { ConnectorTool } from '@cellar/shared'
import { ConnectorError } from './types.js'
import { ZIP_LIMITS } from './safe-zip.js'

const run = promisify(execFile)

/** A resolved path must be the base itself or sit below it. */
export function withinRoot(base: string, target: string): boolean {
  const root = path.resolve(base)
  const resolved = path.resolve(target)
  return resolved === root || resolved.startsWith(root + path.sep)
}
const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const SKILL_HOSTS = new Set(['github.com', 'raw.githubusercontent.com'])

export function isSkillSource(raw: string): boolean {
  try {
    const url = new URL(raw.trim())
    return url.protocol === 'https:' && SKILL_HOSTS.has(url.hostname.toLowerCase())
  } catch {
    return false
  }
}
const SAFE_PART = /^[A-Za-z0-9._-]+$/
const safePart = (part: string): boolean => SAFE_PART.test(part) && part !== '.' && part !== '..'

/** Exactly two safe repo segments; `.git` is not part of the name. */
function repoOf(url: string): [string, string] {
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)$/.exec(url)
  if (!match) throw new ConnectorError('invalid_input', '技能地址只收 github.com 仓库')
  const owner = match[1]!
  const repo = match[2]!.replace(/\.git$/i, '')
  if (!safePart(owner) || !safePart(repo)) throw new ConnectorError('invalid_input', '仓库名不能是 . 或 ..')
  return [owner, repo]
}

export interface SkillSource {
  /** Clone URL. */
  url: string
  /** Where it was found, kept for display and updates. */
  source: string
  commitRef?: string
  subpath?: string
}

function safeParts(raw: string): string[] | null {
  let parts: string[]
  try {
    parts = raw.split('/').filter(Boolean).map((part) => decodeURIComponent(part))
  } catch {
    return null
  }
  return parts.every(safePart) ? parts : null
}

/** A GitHub repo or one skill directory; raw.githubusercontent.com is accepted too. */
export function parseSkillSource(raw: string): SkillSource {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new ConnectorError('invalid_input', '技能地址要是 GitHub 仓库或仓库里的技能目录')
  }
  if (url.protocol !== 'https:' || !SKILL_HOSTS.has(url.hostname.toLowerCase())) {
    throw new ConnectorError('invalid_input', '技能地址只收 github.com 或 raw.githubusercontent.com 的 https 地址')
  }
  if (url.username || url.password || url.port !== '') throw new ConnectorError('invalid_input', '地址不要带账号密码或端口')
  const parts = safeParts(url.pathname)
  if (!parts || parts.length < 2) throw new ConnectorError('invalid_input', '地址里没有仓库')
  const owner = parts[0]!
  const repo = parts[1]!.replace(/\.git$/i, '')
  if (!safePart(owner) || !safePart(repo)) throw new ConnectorError('invalid_input', '仓库名不能是 . 或 ..')
  const repoUrl = `https://github.com/${owner}/${repo}`
  if (parts.length === 2) return { url: repoUrl, source: repoUrl }
  if (url.hostname.toLowerCase() === 'raw.githubusercontent.com') {
    const [ref, ...rest] = parts.slice(2)
    if (!ref || rest.length === 0) throw new ConnectorError('invalid_input', 'raw 地址里缺分支或技能目录')
    if (rest.at(-1) === 'SKILL.md') rest.pop()
    const subpath = rest.join('/') || undefined
    return { url: repoUrl, source: subpath ? `${repoUrl}/tree/${ref}/${subpath}` : `${repoUrl}/tree/${ref}`, commitRef: ref, subpath }
  }
  const kind = parts[2]
  if (kind !== 'tree' && kind !== 'blob') throw new ConnectorError('invalid_input', '仓库后面的路径要是 tree 或 blob')
  const ref = parts[3]
  if (!ref) throw new ConnectorError('invalid_input', '链接里缺分支')
  const rest = parts.slice(4)
  if (rest.at(-1) === 'SKILL.md') rest.pop()
  const subpath = rest.join('/') || undefined
  return { url: repoUrl, source: subpath ? `${repoUrl}/tree/${ref}/${subpath}` : `${repoUrl}/tree/${ref}`, commitRef: ref, subpath }
}


export async function realWithin(base: string, target: string): Promise<boolean> {
  try {
    return withinRoot(await realpath(base), await realpath(target))
  } catch {
    return false
  }
}

export interface ParsedSkill {
  name: string
  description: string
  license: string
  compatibility: string
  keywords: string[]
  allowedTools: string[]
  body: string
  dir: string
}

function list(value: string | undefined, max: number): string[] {
  if (!value) return []
  return value
    .replace(/^\[|\]$/g, '')
    .split(/[,，]/)
    .map((entry) => entry.trim().replace(/^["']|["']$/g, ''))
    .filter((entry) => entry !== '' && entry.length <= max)
    .slice(0, 10)
}

/** Claude-style `Bash(git:*) Read Write` or comma lists; arguments are dropped. */
function tools(value: string | undefined): string[] {
  if (!value) return []
  const out = value
    .replace(/^\[|\]$/g, '')
    .replace(/\([^)]*\)/g, '')
    .split(/[\s,，]+/)
    .map((entry) => entry.trim().replace(/^["']|["']$/g, ''))
    .filter((entry) => entry !== '' && entry.length <= 64)
  return [...new Set(out)].slice(0, 50)
}

/** Reads the frontmatter subset the Agent Skills spec requires. */
export function parseSkill(text: string): { name: string; description: string; license: string; compatibility: string; keywords: string[]; allowedTools: string[] } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text)
  if (!match) throw new ConnectorError('upstream_error', 'SKILL.md 缺 frontmatter')
  const fields: Record<string, string> = {}
  for (const line of (match[1] ?? '').split(/\r?\n/)) {
    const pair = /^([\w-]+):\s*(.*)$/.exec(line)
    if (pair) fields[pair[1] as string] = (pair[2] ?? '').replace(/^["']|["']$/g, '')
  }
  const name = fields.name ?? ''
  const description = fields.description ?? ''
  if (!NAME_RE.test(name) || name.length > 64) throw new ConnectorError('upstream_error', `技能名不合规范：${name || '空'}`)
  if (description.trim() === '' || description.length > 1024) throw new ConnectorError('upstream_error', '技能描述为空或超过 1024 字')
  return {
    name,
    description,
    license: fields.license ?? '',
    compatibility: fields.compatibility ?? '',
    keywords: list(fields.keywords, 20),
    allowedTools: tools(fields['allowed-tools']),
  }
}

/** Skill directories hold one SKILL.md, or one per direct subdirectory. */
async function ordinaryFile(file: string): Promise<boolean> {
  const info = await lstat(file).catch(() => null)
  return info?.isFile() === true
}

async function ordinaryDir(dir: string): Promise<boolean> {
  const info = await lstat(dir).catch(() => null)
  return info?.isDirectory() === true
}

/** Skill directories hold one SKILL.md, or one per direct subdirectory. */
export async function findSkills(root: string): Promise<{ dir: string; file: string }[]> {
  if (!(await ordinaryDir(root))) throw new ConnectorError('no_skill', '仓库或这个目录里没有 SKILL.md')
  const single = path.join(root, 'SKILL.md')
  if (await ordinaryFile(single)) return [{ dir: root, file: single }]
  const entries = await readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return []
    throw error
  })
  const found: { dir: string; file: string }[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const file = path.join(root, entry.name, 'SKILL.md')
    if (await ordinaryFile(file)) found.push({ dir: path.join(root, entry.name), file })
  }
  if (found.length === 0) throw new ConnectorError('no_skill', '仓库或这个目录里没有 SKILL.md')
  return found
}

export async function readSkills(root: string): Promise<ParsedSkill[]> {
  const dirs = await findSkills(root)
  const out: ParsedSkill[] = []
  for (const item of dirs) {
    const text = await readFile(item.file, 'utf8')
    out.push({ ...parseSkill(text), body: text, dir: item.dir })
  }
  return out
}

/** Refuse symlinks, non-regular files and trees larger than the zip limits. */
export async function measureTree(root: string): Promise<void> {
  const state = { files: 0, bytes: 0 }
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 32) throw new ConnectorError('upstream_error', '仓库目录太深')
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      const info = await lstat(full)
      if (info.isSymbolicLink()) throw new ConnectorError('upstream_error', `仓库里有符号链接：${path.relative(root, full)}`)
      if (info.isDirectory()) {
        state.files += 1
        if (state.files > ZIP_LIMITS.entries) throw new ConnectorError('upstream_error', `仓库条目超过 ${ZIP_LIMITS.entries} 个`)
        await walk(full, depth + 1)
        continue
      }
      if (!info.isFile()) throw new ConnectorError('upstream_error', `仓库里有非普通文件：${path.relative(root, full)}`)
      state.files += 1
      state.bytes += info.size
      if (state.files > ZIP_LIMITS.entries) throw new ConnectorError('upstream_error', `仓库文件超过 ${ZIP_LIMITS.entries} 个`)
      if (info.size > ZIP_LIMITS.fileBytes) throw new ConnectorError('upstream_error', `单个文件超过 ${ZIP_LIMITS.fileBytes / 1024 / 1024} MB`)
      if (state.bytes > ZIP_LIMITS.totalBytes) throw new ConnectorError('upstream_error', `仓库总大小超过 ${ZIP_LIMITS.totalBytes / 1024 / 1024} MB`)
    }
  }
  await walk(root, 0)
}

const LICENSE_FILES = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'COPYING', 'COPYING.md', 'SPDX', 'SPDX.txt']
const SPDX: [RegExp, string][] = [
  [/^MIT$/i, 'MIT 许可'],
  [/^ISC$/i, 'ISC 许可'],
  [/^BSD-[23]-Clause$/i, 'BSD 许可'],
  [/^Apache-2\.0$/i, 'Apache 许可'],
  [/^MPL-2\.0$/i, 'MPL 许可'],
  [/^AGPL-[23]\.0(?:-only|-or-later)?$/i, 'AGPL 许可'],
  [/^LGPL-[23]\.0(?:-only|-or-later)?$/i, 'LGPL 许可'],
  [/^GPL-[23]\.0(?:-only|-or-later)?$/i, 'GPL 许可'],
  [/^CC-BY-NC(?:-[A-Z]+)*-?[0-9.]*$/i, '非商业许可'],
  [/^PolyForm-Noncommercial-[0-9.]+$/i, '非商业许可'],
  [/^(?:CC0-[0-9.]+|Unlicense)$/i, '公共领域'],
  [/^UNLICENSED$/i, '未写明开源许可'],
]

function licensePhrase(raw: string): string | null {
  const text = raw.normalize('NFKC').replace(/\r/g, '').trim().slice(0, 100_000)
  if (text === '') return null
  const identifier = /SPDX-License-Identifier:\s*([A-Za-z0-9.+-]+)/i.exec(text)?.[1]
    ?? (!text.includes('\n') && /^[A-Za-z0-9.+-]+$/.test(text) ? text : undefined)
  if (identifier) {
    const mapped = SPDX.find(([pattern]) => pattern.test(identifier))
    if (mapped) return mapped[1]
    return `其他许可（${identifier.slice(0, 40)}）`
  }
  const title = text.slice(0, 500)
  const headings: [RegExp, string][] = [
    [/\bMozilla Public License\b/i, 'MPL 许可'],
    [/\bGNU Affero General Public License\b/i, 'AGPL 许可'],
    [/\bGNU Lesser General Public License\b/i, 'LGPL 许可'],
    [/\bGNU General Public License\b/i, 'GPL 许可'],
    [/\bApache License\b/i, 'Apache 许可'],
    [/\bMIT License\b/i, 'MIT 许可'],
    [/\bISC License\b/i, 'ISC 许可'],
    [/\bBSD\b|Redistribution and use in source and binary forms/i, 'BSD 许可'],
    [/\bPolyForm Noncommercial\b/i, '非商业许可'],
    [/\bAttribution-NonCommercial\b/i, '非商业许可'],
  ]
  for (const [pattern, value] of headings) if (pattern.test(title)) return value
  if (/\bGNU AFFERO GENERAL PUBLIC LICENSE\b/i.test(text)) return 'AGPL 许可'
  if (/\bGNU LESSER GENERAL PUBLIC LICENSE\b/i.test(text)) return 'LGPL 许可'
  if (/\bGNU GENERAL PUBLIC LICENSE\b/i.test(text)) return 'GPL 许可'
  if (/\bApache License\b/i.test(text)) return 'Apache 许可'
  if (/\bMozilla Public License\b/i.test(text)) return 'MPL 许可'
  if (/Permission is hereby granted, free of charge/i.test(text)) return 'MIT 许可'
  if (/Permission to use, copy, modify, and\/or distribute/i.test(text)) return 'ISC 许可'
  if (/\bThe Unlicense\b|\bCC0 1\.0\b/i.test(text)) return '公共领域'
  if (/\bCC-BY-NC|\bNon-?Commercial\b|\bPolyForm Noncommercial\b/i.test(text)) return '非商业许可'
  if (/Redistribution and use in source and binary forms/i.test(text)) return 'BSD 许可'
  if (/\bAll rights reserved\b|\bUNLICENSED\b/i.test(text)) return '未写明开源许可'
  return '其他许可'
}

async function fileLicense(file: string): Promise<string | null> {
  try {
    const info = await lstat(file)
    if (!info.isFile() || info.size > 256 * 1024) return null
    return licensePhrase(await readFile(file, 'utf8'))
  } catch {
    return null
  }
}

async function declaredLicense(dir: string): Promise<string | null> {
  for (const name of LICENSE_FILES) {
    const found = await fileLicense(path.join(dir, name))
    if (found) return found
  }
  const manifest = path.join(dir, 'package.json')
  try {
    const info = await lstat(manifest)
    if (!info.isFile() || info.size > 256 * 1024) return null
    const row = JSON.parse(await readFile(manifest, 'utf8')) as { license?: unknown }
    if (typeof row.license === 'string') return licensePhrase(row.license)
  } catch {
    // No package manifest.
  }
  return null
}

/** License next to the skill, up to the repo root, then SKILL.md frontmatter. */
export async function skillLicense(root: string, dir: string, declared: string): Promise<string> {
  let at = dir
  for (;;) {
    const found = await declaredLicense(at)
    if (found) return found
    if (at === root) break
    const parent = path.dirname(at)
    if (parent === at || !withinRoot(root, parent)) break
    at = parent
  }
  return licensePhrase(declared) ?? '没写许可证'
}

/**
 * Every skill becomes one tool: only name and description enter the tool list,
 * the body is returned on first use.
 */
export function skillTools(skills: ParsedSkill[], base: string): ConnectorTool[] {
  return skills.map((skill, index) => ({
    name: toolName(skill.name, index),
    title: skill.name,
    description: skill.description,
    dir: `${base}/${skill.name}`,
    base,
    ...(skill.keywords.length > 0 ? { keywords: skill.keywords } : {}),
    ...(skill.allowedTools.length > 0 ? { allowedTools: skill.allowedTools } : {}),
  }))
}

function toolName(name: string, index: number): string {
  const clean = name.replace(/[^a-z0-9-]/g, '-').slice(0, 56)
  return `${clean || `skill-${index}`}`
}

/** Git through the controlled connector proxy, ignoring ambient proxy vars. */
export function gitEnv(config: ApiConfig): NodeJS.ProcessEnv {
  const controlled = config.connectorAllowPrivate === false
  const proxy = controlled ? config.connectorProxy : config.pushProxy || config.connectorProxy
  if (controlled && !proxy) throw new ConnectorError('egress_blocked', '连接器出网代理没配置')
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }
  if (proxy) Object.assign(env, { https_proxy: proxy, http_proxy: proxy, HTTPS_PROXY: proxy, HTTP_PROXY: proxy })
  for (const key of ['ALL_PROXY', 'all_proxy', ...(proxy ? ['NO_PROXY', 'no_proxy'] : [])]) delete env[key]
  return env
}

export function resolveFailure(error: unknown): ConnectorError {
  if (error instanceof WebhookError) {
    if (error.code === 'private') return new ConnectorError('egress_blocked', error.message)
    if (error.code === 'bad_url') return new ConnectorError('invalid_input', error.message)
  }
  return new ConnectorError('connect_failed', '连不上 GitHub')
}

export function gitFailure(message: string): ConnectorError {
  if (/ERR_CHILD_PROCESS_STDIO_MAXBUFFER|maxBuffer/i.test(message)) return new ConnectorError('upstream_error', '仓库条目太多，读不完')
  if (/HTTP code 40[37] from proxy|proxy.*\b40[37]\b|\b407\b/i.test(message)) return new ConnectorError('egress_blocked', '出网代理拒连')
  if (/repository not found|could not read username|authentication failed|\b40[34]\b/i.test(message)) {
    return new ConnectorError('repo_missing', '仓库不存在，或者是私有仓库')
  }
  return new ConnectorError('connect_failed', '拉取技能失败')
}

async function measureCommit(env: NodeJS.ProcessEnv, dest: string): Promise<void> {
  const missing = await run('git', ['rev-list', '--objects', '--missing=print', 'FETCH_HEAD'], { cwd: dest, env, timeout: 60_000, maxBuffer: 32 * 1024 * 1024 })
  if (missing.stdout.split('\n').some((line) => line.startsWith('?'))) throw new ConnectorError('upstream_error', '仓库有超过单文件上限的对象')
  const listed = await run('git', ['ls-tree', '-r', '-t', '-l', '-z', 'FETCH_HEAD'], { cwd: dest, env, timeout: 60_000, maxBuffer: 32 * 1024 * 1024 })
  let entries = 0
  let bytes = 0
  for (const row of listed.stdout.split('\0')) {
    if (row === '') continue
    const tab = row.indexOf('\t')
    const fields = row.slice(0, tab).trim().split(/\s+/)
    const size = Number(fields[3] ?? 0)
    const file = row.slice(tab + 1)
    entries += 1
    if (entries > ZIP_LIMITS.entries) throw new ConnectorError('upstream_error', `仓库条目超过 ${ZIP_LIMITS.entries} 个`)
    if (file.split('/').length > 32) throw new ConnectorError('upstream_error', '仓库目录太深')
    if (fields[1] !== 'blob' || !Number.isFinite(size)) continue
    bytes += size
    if (size > ZIP_LIMITS.fileBytes) throw new ConnectorError('upstream_error', `单个文件超过 ${ZIP_LIMITS.fileBytes / 1024 / 1024} MB`)
    if (bytes > ZIP_LIMITS.totalBytes) throw new ConnectorError('upstream_error', `仓库展开超过 ${ZIP_LIMITS.totalBytes / 1024 / 1024} MB`)
  }
}

/** Runs git after address validation; file URLs are only for tests. */
export async function checkoutAt(config: ApiConfig, url: string, commit: string, dest: string): Promise<void> {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new ConnectorError('upstream_error', '提交号要是 40 位十六进制')
  const env = gitEnv(config)
  await rm(dest, { recursive: true, force: true })
  await mkdir(dest, { recursive: true })
  try {
    await run('git', ['-c', 'core.symlinks=false', '-c', 'core.hooksPath=/dev/null', 'init', '-q'], { cwd: dest, env })
    await run('git', ['remote', 'add', 'origin', url], { cwd: dest, env })
    await run('git', ['-c', 'http.followRedirects=false', '-c', 'filter.lfs.smudge=', '-c', 'filter.lfs.process=', '-c', 'filter.lfs.required=false', 'fetch', '-q', '--depth', '1', `--filter=blob:limit=${ZIP_LIMITS.fileBytes + 1}`, 'origin', commit], { cwd: dest, env, timeout: 120_000 })
    await measureCommit(env, dest)
    await run('git', ['-c', 'core.symlinks=false', '-c', 'core.hooksPath=/dev/null', '-c', 'filter.lfs.smudge=', '-c', 'filter.lfs.process=', '-c', 'filter.lfs.required=false', 'checkout', '-q', 'FETCH_HEAD'], { cwd: dest, env })
  } catch (error) {
    if (error instanceof ConnectorError) throw error
    const message = (error instanceof Error ? error.message : String(error)).replaceAll(dest, '')
    const classified = gitFailure(message)
    throw new ConnectorError(classified.category, classified.message, message)
  }
  await rm(path.join(dest, '.git'), { recursive: true, force: true })
}

/** Clone a public GitHub repo at a pinned commit into `dest` (host side). */
export async function cloneAt(config: ApiConfig, url: string, commit: string, dest: string): Promise<void> {
  repoOf(url)
  try {
    await resolveFetchTarget(new URL(url), [])
  } catch (error) {
    throw resolveFailure(error)
  }
  await checkoutAt(config, url, commit, dest)
}

/** Resolve the remote HEAD commit without cloning, for install previews. */
/** ls-remote without address checks; file URLs are only for tests. */
export async function remoteAt(config: ApiConfig, url: string, ref = 'HEAD'): Promise<string> {
  const env = gitEnv(config)
  try {
    const shaRef = /^[0-9a-f]{40}$/.test(ref)
    const patterns = ref === 'HEAD' || shaRef
      ? []
      : [`refs/heads/${ref}`, `refs/tags/${ref}^{}`, `refs/tags/${ref}`]
    const { stdout } = await run('git', ['-c', 'http.followRedirects=false', 'ls-remote', url, ...patterns], { env, timeout: 60_000 })
    const lines = stdout.trim().split('\n').filter(Boolean)
    let sha = ''
    if (shaRef) sha = lines.find((line) => line.startsWith(ref))?.split(/\s+/)[0] ?? ''
    else if (ref !== 'HEAD') {
      const tag = lines.find((line) => line.endsWith(`refs/tags/${ref}^{}`))
        ?? lines.find((line) => line.endsWith(`refs/tags/${ref}`))
      sha = lines.find((line) => line.endsWith(`refs/heads/${ref}`))?.split(/\s+/)[0] ?? tag?.split(/\s+/)[0] ?? ''
    } else sha = lines[0]?.split(/\s+/)[0] ?? ''
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new ConnectorError('invalid_input', '分支或提交不存在')
    return sha
  } catch (error) {
    if (error instanceof ConnectorError) throw error
    throw gitFailure(error instanceof Error ? error.message : String(error))
  }
}

export async function remoteHead(config: ApiConfig, url: string, ref = 'HEAD'): Promise<string> {
  repoOf(url)
  try {
    await resolveFetchTarget(new URL(url), [])
  } catch (error) {
    throw resolveFailure(error)
  }
  if (/^[0-9a-f]{40}$/.test(ref)) return ref
  return remoteAt(config, url, ref)
}


export async function copySkill(skill: ParsedSkill, destDir: string): Promise<void> {
  const state = { files: 0, bytes: 0 }
  const copy = async (from: string, to: string): Promise<void> => {
    const info = await lstat(from)
    if (info.isSymbolicLink()) throw new ConnectorError('upstream_error', `技能里有符号链接：${path.relative(skill.dir, from)}`)
    if (info.isDirectory()) {
      await mkdir(to, { recursive: true })
      for (const name of await readdir(from)) await copy(path.join(from, name), path.join(to, name))
      return
    }
    if (!info.isFile()) return
    state.files += 1
    state.bytes += info.size
    if (state.files > ZIP_LIMITS.entries || info.size > ZIP_LIMITS.fileBytes || state.bytes > ZIP_LIMITS.totalBytes) {
      throw new ConnectorError('upstream_error', '技能文件超过大小上限')
    }
    await writeFile(to, await readFile(from), { mode: info.mode & 0o777 })
  }
  await copy(skill.dir, destDir)
}
