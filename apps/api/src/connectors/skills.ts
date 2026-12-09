import { execFile } from 'node:child_process'
import { cp, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import type { ApiConfig } from '../config.js'
import { resolveFetchTarget } from '../fetch-target.js'
import type { ConnectorTool } from '@cellar/shared'
import { ConnectorError } from './types.js'

const run = promisify(execFile)

/** A resolved path must be the base itself or sit below it. */
export function withinRoot(base: string, target: string): boolean {
  const root = path.resolve(base)
  const resolved = path.resolve(target)
  return resolved === root || resolved.startsWith(root + path.sep)
}
const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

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
export async function findSkills(root: string): Promise<{ dir: string; file: string }[]> {
  const single = path.join(root, 'SKILL.md')
  if (await stat(single).then(() => true, () => false)) return [{ dir: root, file: single }]
  const entries = await readdir(root, { withFileTypes: true })
  const found: { dir: string; file: string }[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const file = path.join(root, entry.name, 'SKILL.md')
    if (await stat(file).then(() => true, () => false)) found.push({ dir: path.join(root, entry.name), file })
  }
  if (found.length === 0) throw new ConnectorError('upstream_error', '没找到 SKILL.md')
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
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' }
  if (proxy) Object.assign(env, { https_proxy: proxy, http_proxy: proxy, HTTPS_PROXY: proxy, HTTP_PROXY: proxy })
  for (const key of ['ALL_PROXY', 'all_proxy', ...(proxy ? ['NO_PROXY', 'no_proxy'] : [])]) delete env[key]
  return env
}

/** Clone a git repo at a pinned commit into `dest` (host side). */
export async function cloneAt(config: ApiConfig, url: string, commit: string, dest: string): Promise<void> {
  if (!/^https:\/\/[\w.-]+\/[\w./-]+$/.test(url)) throw new ConnectorError('connect_failed', '技能地址要是 https git 地址')
  try {
    await resolveFetchTarget(new URL(url), [])
  } catch (error) {
    throw new ConnectorError('egress_blocked', error instanceof Error ? error.message : String(error))
  }
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new ConnectorError('upstream_error', '提交号要是 40 位十六进制')
  const env = gitEnv(config)
  await rm(dest, { recursive: true, force: true })
  await mkdir(dest, { recursive: true })
  try {
    await run('git', ['init', '-q'], { cwd: dest, env })
    await run('git', ['remote', 'add', 'origin', url], { cwd: dest, env })
    await run('git', ['-c', 'http.followRedirects=false', 'fetch', '-q', '--depth', '1', 'origin', commit], { cwd: dest, env, timeout: 120_000 })
    await run('git', ['checkout', '-q', 'FETCH_HEAD'], { cwd: dest, env })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new ConnectorError('connect_failed', `拉取技能失败：${message.slice(0, 300)}`)
  }
  await rm(path.join(dest, '.git'), { recursive: true, force: true })
}

/** Resolve the remote HEAD commit without cloning, for install previews. */
export async function remoteHead(config: ApiConfig, url: string): Promise<string> {
  if (!/^https:\/\/[\w.-]+\/[\w./-]+$/.test(url)) throw new ConnectorError('connect_failed', '技能地址要是 https git 地址')
  try {
    await resolveFetchTarget(new URL(url), [])
  } catch (error) {
    throw new ConnectorError('egress_blocked', error instanceof Error ? error.message : String(error))
  }
  const env = gitEnv(config)
  try {
    const { stdout } = await run('git', ['-c', 'http.followRedirects=false', 'ls-remote', url, 'HEAD'], { env, timeout: 60_000 })
    const sha = stdout.trim().split(/\s+/)[0] ?? ''
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('no HEAD')
    return sha
  } catch (error) {
    throw new ConnectorError('connect_failed', `取提交号失败：${(error instanceof Error ? error.message : String(error)).slice(0, 300)}`)
  }
}

export async function copySkill(skill: ParsedSkill, destDir: string): Promise<void> {
  await mkdir(destDir, { recursive: true })
  await cp(skill.dir, destDir, { recursive: true })
}
