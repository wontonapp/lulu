import { execFile } from 'node:child_process'
import { access, appendFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import { copyTree, type Storage } from '@atelier/storage'

const run = promisify(execFile)
const EXCLUDE = ['uploads/', '.versions/', '.cobuild-check/']

export async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await run('git', ['-C', cwd, ...args], { maxBuffer: 4 * 1024 * 1024 })
  return stdout.trim()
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
  const template = storage.template(buildId)
  if (!(await exists(path.join(template, 'public/index.html')))) throw new Error('模板不存在')
  await copyTree(template, taskDir, {
    exclude: ['.git/worktrees', '.cobuild-check'],
    dirMode: 0o777,
    fileMode: 0o666,
  })
  await appendFile(path.join(taskDir, '.git/info/exclude'), `${EXCLUDE.join('\n')}\n`)
  await git(taskDir, ['config', 'user.name', '噜噜'])
  await git(taskDir, ['config', 'user.email', 'lulu@atelier.local'])
  const remote = `/storage/${path.relative(storage.root, template)}`
  await git(taskDir, ['remote', 'remove', 'origin']).catch(() => undefined)
  await git(taskDir, ['remote', 'add', 'origin', remote])
  const base = await git(taskDir, ['rev-parse', 'HEAD'])
  await git(taskDir, ['switch', '-c', `sub/${claimId}`])
  return base
}

/** Bring the claim onto the latest shared version before submitting again. */
export async function syncWorkspace(storage: Storage, buildId: string, taskDir: string): Promise<void> {
  await git(taskDir, ['fetch', storage.template(buildId), 'main'])
  try {
    await git(taskDir, ['rebase', 'FETCH_HEAD'])
  } catch (error) {
    await git(taskDir, ['rebase', '--abort']).catch(() => undefined)
    throw new Error(`有冲突：${(error as Error).message.split('\n')[0]}`)
  }
}

export async function commitWorkspace(taskDir: string, message: string): Promise<string> {
  await git(taskDir, ['add', '-A'])
  const dirty = await git(taskDir, ['status', '--porcelain'])
  if (dirty === '') throw new Error('工作区没有改动')
  await git(taskDir, ['commit', '-m', message])
  return git(taskDir, ['rev-parse', 'HEAD'])
}

export async function resetSoft(taskDir: string, base: string): Promise<void> {
  await git(taskDir, ['reset', base])
}

export async function branchOf(taskDir: string): Promise<string> {
  return git(taskDir, ['branch', '--show-current'])
}

export async function diffNames(taskDir: string, base: string, head: string): Promise<{ path: string; status: string }[]> {
  const raw = await git(taskDir, ['diff', '--name-status', `${base}..${head}`])
  return raw === '' ? [] : raw.split('\n').map((line) => {
    const [status, ...rest] = line.split('\t')
    return { status: status ?? '', path: rest.join('\t') }
  })
}

export async function diffNumstat(taskDir: string, base: string, head: string): Promise<{ path: string; added: number; deleted: number }[]> {
  const raw = await git(taskDir, ['diff', '--numstat', `${base}..${head}`])
  return raw === '' ? [] : raw.split('\n').map((line) => {
    const [added, deleted, ...rest] = line.split('\t')
    return {
      path: rest.join('\t'),
      added: added === '-' ? 0 : Number(added),
      deleted: deleted === '-' ? 0 : Number(deleted),
    }
  })
}

export async function diffText(taskDir: string, base: string, head: string): Promise<string> {
  return git(taskDir, ['diff', '--binary', `${base}..${head}`])
}

export async function removeWorkspace(taskDir: string): Promise<void> {
  await rm(taskDir, { recursive: true, force: true })
}
