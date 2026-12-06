import { execFile } from 'node:child_process'
import { cp, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import type { ApiConfig } from '../config.js'
import { ConnectorError, type ConnectorTool } from './types.js'

const run = promisify(execFile)
const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export interface ParsedSkill {
  name: string
  description: string
  license: string
  compatibility: string
  body: string
  dir: string
}

/** Reads the frontmatter subset the Agent Skills spec requires. */
export function parseSkill(text: string): { name: string; description: string; license: string; compatibility: string } {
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
  return { name, description, license: fields.license ?? '', compatibility: fields.compatibility ?? '' }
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
  }))
}

function toolName(name: string, index: number): string {
  const clean = name.replace(/[^a-z0-9-]/g, '-').slice(0, 56)
  return `${clean || `skill-${index}`}`
}

/** Clone a git repo at a pinned commit into `dest` (host side). */
export async function cloneAt(config: ApiConfig, url: string, commit: string, dest: string): Promise<void> {
  if (!/^https:\/\/[\w.-]+\/[\w./-]+$/.test(url)) throw new ConnectorError('connect_failed', '技能地址要是 https git 地址')
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new ConnectorError('upstream_error', '提交号要是 40 位十六进制')
  const proxy = config.pushProxy
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(proxy ? { https_proxy: proxy, http_proxy: proxy } : {}) }
  await rm(dest, { recursive: true, force: true })
  await mkdir(dest, { recursive: true })
  try {
    await run('git', ['init', '-q'], { cwd: dest, env })
    await run('git', ['remote', 'add', 'origin', url], { cwd: dest, env })
    await run('git', ['fetch', '-q', '--depth', '1', 'origin', commit], { cwd: dest, env, timeout: 120_000 })
    await run('git', ['checkout', '-q', 'FETCH_HEAD'], { cwd: dest, env })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new ConnectorError('connect_failed', `拉取技能失败：${message.slice(0, 300)}`)
  }
  await rm(path.join(dest, '.git'), { recursive: true, force: true })
}

/** Resolve the remote HEAD commit without cloning, for install previews. */
export async function remoteHead(config: ApiConfig, url: string): Promise<string> {
  const proxy = config.pushProxy
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(proxy ? { https_proxy: proxy, http_proxy: proxy } : {}) }
  try {
    const { stdout } = await run('git', ['ls-remote', url, 'HEAD'], { env, timeout: 60_000 })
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
