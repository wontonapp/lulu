import { execFile } from 'node:child_process'
import { access, appendFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import { copyTree, type Storage } from '@atelier/storage'

import type { ExecClient } from '../exec.js'

const run = promisify(execFile)
const EXCLUDE = ['uploads/', '.versions/', '.cobuild-check/', '.cobuild-submit.bundle', '.cobuild-merge.bundle']
/** Config a participant-controlled repository may override. */
const HOST_OPTS = [
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.fsmonitor=false',
  '-c', 'core.sshCommand=false',
  '-c', 'protocol.ext.allow=never',
  '-c', 'commit.gpgsign=false',
  '-c', 'core.quotePath=false',
  '--no-optional-locks',
]

/** Host git on a trusted template or a fresh copy; hooks are disabled. */
export async function hostGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await run('git', ['-C', cwd, ...HOST_OPTS, ...args], {
    maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' },
  })
  return stdout
}

export interface SandboxGit {
  exec: ExecClient
  taskId: string
  userId: string
}

const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`

/** Run git inside the participant's sandbox, where its hooks are harmless. */
export async function sandboxGit(git: SandboxGit, cwd: string | undefined, args: string[], timeoutMs = 60_000): Promise<string> {
  const command = ['git']
  if (cwd) command.push('-C', cwd)
  command.push(...HOST_OPTS, ...args)
  const result = await git.exec.run({
    taskId: git.taskId,
    userId: git.userId,
    command: command.map(quote).join(' '),
    timeoutMs,
    env: { GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' },
  })
  if (result.exitCode !== 0 || result.timedOut) {
    throw new Error(`git ${args[0]} 失败：${(result.stderr || result.stdout).trim().slice(0, 1_000)}`)
  }
  return result.stdout
}

async function exists(target: string): Promise<boolean> {
  return access(target).then(() => true, () => false)
}

/**
 * Copies the build template (objects included) into the task directory, the
 * task directory itself is the repository. A reflink copy keeps the per-person
 * cost near zero and survives the sandbox path mapping without rewriting .git.
 */
export async function prepareWorkspace(storage: Storage, buildId: string, claimId: string, buildTitle: string, cardTitle: string, taskDir: string): Promise<string> {
  void buildTitle
  void cardTitle
  const template = storage.template(buildId)
  if (!(await exists(path.join(template, 'public/index.html')))) throw new Error('模板不存在')
  await copyTree(template, taskDir, {
    exclude: ['.git/worktrees', '.cobuild-check'],
    dirMode: 0o777,
    fileMode: 0o666,
  })
  await appendFile(path.join(taskDir, '.git/info/exclude'), `${EXCLUDE.join('\n')}\n`)
  await hostGit(taskDir, ['config', 'user.name', '噜噜'])
  await hostGit(taskDir, ['config', 'user.email', 'lulu@atelier.local'])
  const remote = `/storage/${path.relative(storage.root, template)}`
  await hostGit(taskDir, ['remote', 'remove', 'origin']).catch(() => undefined)
  await hostGit(taskDir, ['remote', 'add', 'origin', remote])
  const base = (await hostGit(taskDir, ['rev-parse', 'HEAD'])).trim()
  await hostGit(taskDir, ['switch', '-c', `sub/${claimId}`])
  return base
}

export async function syncWorkspace(git: SandboxGit, templateContainer: string): Promise<string> {
  await sandboxGit(git, undefined, ['fetch', templateContainer, 'main'])
  try {
    await sandboxGit(git, undefined, ['rebase', 'FETCH_HEAD'])
  } catch (error) {
    await sandboxGit(git, undefined, ['rebase', '--abort']).catch(() => undefined)
    throw new Error(`有冲突：${(error as Error).message.split('\n')[0]}`)
  }
  return (await sandboxGit(git, undefined, ['rev-parse', 'FETCH_HEAD'])).trim()
}

export async function commitWorkspace(git: SandboxGit, message: string): Promise<string> {
  await sandboxGit(git, undefined, ['add', '-A'])
  const dirty = await sandboxGit(git, undefined, ['status', '--porcelain'])
  if (dirty.trim() === '') throw new Error('工作区没有改动')
  await sandboxGit(git, undefined, ['commit', '--no-verify', '-m', message])
  return (await sandboxGit(git, undefined, ['rev-parse', 'HEAD'])).trim()
}

export async function resetTo(git: SandboxGit, base: string): Promise<void> {
  await sandboxGit(git, undefined, ['reset', base])
}

export async function branchOf(git: SandboxGit): Promise<string> {
  return (await sandboxGit(git, undefined, ['branch', '--show-current'])).trim()
}

/** Bundle the exact submitted commits as data; no upload-pack on the host. */
export async function bundleSubmission(git: SandboxGit, head: string, dest: string): Promise<void> {
  await git.exec.run({ taskId: git.taskId, userId: git.userId, command: `rm -f ${quote(dest)}`, timeoutMs: 10_000 })
  const tip = (await sandboxGit(git, undefined, ['rev-parse', 'HEAD'])).trim()
  if (tip !== head) throw new Error('HEAD 和提交对不上')
  await sandboxGit(git, undefined, ['bundle', 'create', dest, 'HEAD'], 120_000)
}

export async function diffNames(git: SandboxGit, base: string, head: string): Promise<{ path: string; status: string }[]> {
  const raw = await sandboxGit(git, undefined, ['diff', '--no-ext-diff', '--name-status', '--no-renames', '-z', `${base}..${head}`])
  const parts = raw.split('\0').filter((part) => part !== '')
  const out: { path: string; status: string }[] = []
  for (let index = 0; index + 1 < parts.length; index += 2) out.push({ status: parts[index] ?? '', path: parts[index + 1] ?? '' })
  return out
}

export async function diffNumstat(git: SandboxGit, base: string, head: string): Promise<{ path: string; added: number; deleted: number }[]> {
  const raw = await sandboxGit(git, undefined, ['diff', '--no-ext-diff', '--numstat', '--no-renames', '-z', `${base}..${head}`])
  return raw.split('\0').filter((part) => part !== '').map((part) => {
    const [added = '', deleted = '', ...rest] = part.split('\t')
    return {
      path: rest.join('\t'),
      added: added === '-' ? 0 : Number(added),
      deleted: deleted === '-' ? 0 : Number(deleted),
    }
  })
}

export async function symlinks(git: SandboxGit, base: string, head: string): Promise<string[]> {
  const raw = await sandboxGit(git, undefined, ['diff', '--no-ext-diff', '--raw', '--no-renames', '-z', `${base}..${head}`])
  const parts = raw.split('\0')
  const out: string[] = []
  for (let index = 0; index + 1 < parts.length; index += 2) {
    const meta = parts[index] ?? ''
    const mode = meta.split(' ')[1] ?? ''
    if (meta.startsWith(':') && mode === '120000') out.push(parts[index + 1] ?? '')
  }
  return out
}

export async function diffText(git: SandboxGit, base: string, head: string): Promise<string> {
  return sandboxGit(git, undefined, ['diff', '--no-ext-diff', '--binary', '--no-renames', `${base}..${head}`], 120_000)
}
