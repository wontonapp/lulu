import { execFile } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { afterAll, expect, it } from 'vitest'

import type { ApiConfig } from '../src/config.js'
import { WebhookError } from '../src/webhook.js'
import { checkoutAt, cloneAt, copySkill, gitFailure, parseSkillSource, remoteAt, readSkills, remoteHead, resolveFailure, type ParsedSkill } from '../src/connectors/skills.js'

const run = promisify(execFile)
const dirs: string[] = []

afterAll(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

it('clones and copies symlinked SKILL.md and LICENSE as ordinary files', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'skill-nosymlink-'))
  dirs.push(root)
  const outside = path.join(root, 'outside')
  const repo = path.join(root, 'repo')
  const dest = path.join(root, 'clone')
  const installed = path.join(root, 'installed')
  await mkdir(outside)
  await mkdir(repo)
  await writeFile(path.join(outside, 'SKILL.md'), '---\nname: outside\ndescription: 宿主机正文\n---\n不该读到这里')
  await writeFile(path.join(outside, 'LICENSE'), 'OUTSIDE-SECRET')
  await symlink(path.join(outside, 'SKILL.md'), path.join(repo, 'SKILL.md'))
  await symlink(path.join(outside, 'LICENSE'), path.join(repo, 'LICENSE'))
  await run('git', ['init', '-q'], { cwd: repo })
  await run('git', ['add', '.'], { cwd: repo })
  await run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', 'commit', '-qm', 'symlinks'], { cwd: repo })
  const sha = (await run('git', ['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim()

  await expect(cloneAt({ connectorAllowPrivate: true } as ApiConfig, `file://${repo}`, sha, dest)).rejects.toMatchObject({ category: 'invalid_input' })
  await checkoutAt({ connectorAllowPrivate: true } as ApiConfig, `file://${repo}`, sha, dest)
  for (const name of ['SKILL.md', 'LICENSE']) {
    const info = await lstat(path.join(dest, name))
    expect(info.isSymbolicLink()).toBe(false)
    expect(info.isFile()).toBe(true)
    const text = await readFile(path.join(dest, name), 'utf8')
    expect(text).toContain(path.join(outside, name))
    expect(text).not.toContain(name === 'LICENSE' ? 'OUTSIDE-SECRET' : '不该读到这里')
  }

  await expect(readSkills(dest)).rejects.toMatchObject({ category: 'upstream_error' })
  await copySkill({ dir: dest } as ParsedSkill, installed)
  for (const name of ['SKILL.md', 'LICENSE']) {
    const info = await lstat(path.join(installed, name))
    expect(info.isSymbolicLink()).toBe(false)
    expect(await readFile(path.join(installed, name), 'utf8')).toBe(await readFile(path.join(dest, name), 'utf8'))
  }
})

it('classifies git and resolver failures without leaking host paths', () => {
  expect(resolveFailure(new WebhookError('unresolvable', 'dns')).category).toBe('connect_failed')
  expect(resolveFailure(new WebhookError('private', '10.0.0.1')).category).toBe('egress_blocked')
  expect(resolveFailure(new WebhookError('bad_url', 'x')).category).toBe('invalid_input')
  expect(gitFailure('HTTP code 403 from proxy').category).toBe('egress_blocked')
  expect(gitFailure('HTTP code 407 from proxy').category).toBe('egress_blocked')
  expect(gitFailure('remote: Repository not found').category).toBe('repo_missing')
  expect(gitFailure('HTTP code 404').category).toBe('repo_missing')
  expect(gitFailure('fatal: the remote end hung up').category).toBe('connect_failed')
})

it('refuses a symlink inside copySkill even if a fake checkout left one', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'skill-copy-link-'))
  dirs.push(root)
  await writeFile(path.join(root, 'target'), 'x')
  await symlink(path.join(root, 'target'), path.join(root, 'link'))
  await expect(copySkill({ dir: root } as ParsedSkill, path.join(root, 'out'))).rejects.toMatchObject({ category: 'upstream_error' })
})

it('keeps production remoteHead on https only', async () => {
  await expect(remoteHead({ connectorAllowPrivate: true } as ApiConfig, 'file:///tmp/repo')).rejects.toMatchObject({ category: 'invalid_input' })
})

it('rejects a tree bomb before checkout', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'skill-tree-bomb-'))
  dirs.push(root)
  const repo = path.join(root, 'repo')
  const dest = path.join(root, 'dest')
  await mkdir(repo)
  await run('git', ['init', '-q'], { cwd: repo })
  await run('git', ['config', 'uploadpack.allowFilter', 'true'], { cwd: repo })
  await run('git', ['config', 'uploadpack.allowAnySHA1InWant', 'true'], { cwd: repo })
  const blob = path.join(root, 'blob')
  await writeFile(blob, 'x'.repeat(60 * 1024))
  const sha = (await run('git', ['hash-object', '-w', blob], { cwd: repo })).stdout.trim()
  const index: string[] = []
  for (let i = 0; i < 1_800; i += 1) index.push(`--cacheinfo`, `100644,${sha},f${i}`)
  await run('git', ['update-index', '--add', ...index], { cwd: repo, maxBuffer: 32 * 1024 * 1024 })
  const tree = (await run('git', ['write-tree'], { cwd: repo })).stdout.trim()
  const commit = (await run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', 'commit-tree', tree, '-m', 'bomb'], { cwd: repo })).stdout.trim()

  const failure = await checkoutAt({ connectorAllowPrivate: true } as ApiConfig, `file://${repo}`, commit, dest).catch((error: Error) => error)
  expect(failure).toMatchObject({ category: 'upstream_error' })
  expect(await readdir(dest)).toEqual(['.git'])
})

it('peels an annotated tag to its commit', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'skill-tag-'))
  dirs.push(root)
  await writeFile(path.join(root, 'file'), 'x')
  await run('git', ['init', '-q'], { cwd: root })
  await run('git', ['add', '.'], { cwd: root })
  await run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', 'commit', '-qm', 'one'], { cwd: root })
  const sha = (await run('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout.trim()
  await run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', 'tag', '-a', 'v1', '-m', 'v1'], { cwd: root })
  expect(await remoteAt({ connectorAllowPrivate: true } as ApiConfig, `file://${root}`, 'v1')).toBe(sha)
})

it('treats .git case-insensitively in every entry', async () => {
  for (const url of ['https://github.com/acme/.git', 'https://github.com/acme/...GIT']) {
    expect(() => parseSkillSource(url)).toThrow(expect.objectContaining({ category: 'invalid_input' }))
    await expect(cloneAt({ connectorAllowPrivate: true } as ApiConfig, url, '0'.repeat(40), '/tmp/never')).rejects.toMatchObject({ category: 'invalid_input' })
    await expect(remoteHead({ connectorAllowPrivate: true } as ApiConfig, url)).rejects.toMatchObject({ category: 'invalid_input' })
  }
})

it('resolves branches before tags and handles missing refs', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'skill-refs-'))
  dirs.push(root)
  await writeFile(path.join(root, 'file'), 'x')
  await run('git', ['init', '-q'], { cwd: root })
  await run('git', ['add', '.'], { cwd: root })
  await run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', 'commit', '-qm', 'one'], { cwd: root })
  const first = (await run('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout.trim()
  await run('git', ['branch', 'same'], { cwd: root })
  await run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', 'tag', '-a', 'same', '-m', 'same'], { cwd: root })
  await run('git', ['tag', 'light'], { cwd: root })
  expect(await remoteAt({ connectorAllowPrivate: true } as ApiConfig, `file://${root}`, 'same')).toBe(first)
  expect(await remoteAt({ connectorAllowPrivate: true } as ApiConfig, `file://${root}`, 'light')).toBe(first)
  expect(await remoteAt({ connectorAllowPrivate: true } as ApiConfig, `file://${root}`, first)).toBe(first)
  await expect(remoteAt({ connectorAllowPrivate: true } as ApiConfig, `file://${root}`, 'missing')).rejects.toMatchObject({ category: 'invalid_input' })
})

it('rejects a missing filtered object before checkout', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'skill-bigblob-'))
  dirs.push(root)
  await writeFile(path.join(root, 'big'), Buffer.alloc(20 * 1024 * 1024 + 1))
  await run('git', ['init', '-q'], { cwd: root })
  await run('git', ['config', 'uploadpack.allowFilter', 'true'], { cwd: root })
  await run('git', ['add', '.'], { cwd: root })
  await run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', 'commit', '-qm', 'big'], { cwd: root })
  const sha = (await run('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout.trim()
  const dest = path.join(root, 'out')
  await expect(checkoutAt({ connectorAllowPrivate: true } as ApiConfig, `file://${root}`, sha, dest)).rejects.toMatchObject({ category: 'upstream_error' })
  expect(await readdir(dest)).toEqual(['.git'])
})
