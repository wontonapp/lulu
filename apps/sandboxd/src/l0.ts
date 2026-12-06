import type { Session } from '@struktoai/mirage-core'
import { DiskVFS, SessionProfile, Workspace } from '@struktoai/mirage-node'

import type { MountView } from '@atelier/sandbox'

import type { SandboxdConfig } from './config.js'

/**
 * Commands that never need a kernel: mirage builtins and the shell's own
 * words. Everything else is a program and escalates to L1. `python3` is here
 * because monty runs simple scripts; a non-monty import escalates (see
 * `classify`).
 */
const SAFE = [
  // shell words
  ':', '.', '[', '[[', 'alias', 'basename', 'bg', 'break', 'cd', 'continue', 'dirs', 'echo',
  'eval', 'exec', 'exit', 'export', 'false', 'fg', 'getopts', 'hash', 'jobs', 'let', 'local',
  'popd', 'printf', 'pushd', 'pwd', 'read', 'readonly', 'return', 'set', 'shift', 'source',
  'test', 'times', 'trap', 'true', 'type', 'ulimit', 'umask', 'unalias', 'unset', 'wait',
  'which', 'declare', 'typeset', 'mapfile', 'readarray', 'shopt',
  // mirage builtins: files
  'cat', 'cp', 'file', 'find', 'ln', 'ls', 'mkdir', 'mktemp', 'mv', 'readlink', 'realpath',
  'rm', 'rmdir', 'stat', 'touch', 'tree',
  // text
  'awk', 'base64', 'cmp', 'column', 'comm', 'cut', 'diff', 'expand', 'fold', 'grep', 'head',
  'iconv', 'join', 'jq', 'md5', 'nl', 'numfmt', 'paste', 'patch', 'rev', 'rg', 'sed', 'seq',
  'shuf', 'sort', 'split', 'tail', 'tee', 'tr', 'unexpand', 'uniq', 'wc', 'xxd',
  // archives (pure JS)
  'bzip2', 'bunzip2', 'gzip', 'gunzip', 'tar', 'unzip', 'xz', 'unxz', 'zcat', 'zip', 'zstd',
  // system/misc (virtual)
  'arch', 'bc', 'date', 'df', 'du', 'env', 'expr', 'getconf', 'groups', 'hostid', 'hostname',
  'id', 'logname', 'nproc', 'pathchk', 'sleep', 'sync', 'tty', 'uname', 'users', 'who', 'yes',
  // network, gated by the profile's domain allow-list
  'curl', 'wget',
  // in-process interpreters
  'python', 'python3',
]

const KEYWORDS: Record<string, true> = Object.fromEntries(
  ['if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'until', 'do', 'done', 'case', 'esac', 'function', 'select', 'in', '{', '}', '(', ')', '!', 'time'].map((name) => [name, true]),
)

/** Modules monty is known to carry without a native build; anything else runs on L1. */
const MONTY_MODULES: Record<string, true> = Object.fromEntries([
  'abc', 'base64', 'bisect', 'cmath', 'codecs', 'collections', 'colorsys', 'copy', 'csv',
  'dataclasses', 'datetime', 'decimal', 'enum', 'fnmatch', 'fractions', 'functools', 'hashlib',
  'heapq', 'hmac', 'html', 'itertools', 'json', 'math', 'numbers', 'operator', 'pprint',
  'random', 're', 'secrets', 'statistics', 'string', 'struct', 'textwrap', 'time', 'types',
  'typing', 'unicodedata', 'uuid',
].map((name) => [name, true]))

const ALLOWED: Record<string, true> = Object.fromEntries(SAFE.map((name) => [name, true]))

export type Classification = { tier: 'L0' } | { tier: 'L1'; reason: string }

/**
 * L0's loopback is the daemon process: a server started in a container is
 * unreachable there. Anything aimed at a local port belongs on a container.
 */
const LOOPBACK = /(?:^|[\s=:'"(/])(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?(?:[\s/'")?#]|$)/

export function searchAuthority(raw: string): string {
  try {
    const url = new URL(raw)
    // Mirage matches the authority: spell out the default port too.
    return url.port === '' ? `${url.hostname}:80` : url.host
  } catch {
    return ''
  }
}

export function isLoopback(command: string): boolean {
  return LOOPBACK.test(command)
}

/**
 * Decides whether a line stays in the L0 shell. Conservative: anything the
 * parser cannot attribute to a safe builtin escalates, and so does any Python
 * script importing a module monty may lack.
 */
export function classify(command: string): Classification {
  if (isLoopback(command)) return { tier: 'L1', reason: 'loopback address' }
  if (command.includes('$(') || command.includes('`') || command.includes('<(')) {
    return { tier: 'L1', reason: 'command substitution' }
  }
  if (/\bpython3?\b/.test(command)) return classifyPython(command)
  const line = command
    .replace(/\\\n/g, ' ')
    .split(/\|\||&&|[;|\n]/)
  for (let segment of line) {
    segment = segment.trim()
    if (segment === '') continue
    while (/^[({!]\s*/.test(segment)) segment = segment.replace(/^[({!]\s*/, '')
    const words = segment.split(/\s+/).filter(Boolean)
    let index = 0
    while (words[index] !== undefined && /^[A-Za-z_][\w]*=/.test(words[index] as string)) index += 1
    let word = words[index]
    while (word !== undefined && (/^\d*[<>]/.test(word) || word.startsWith('&'))) {
      index += 1
      word = words[index]
    }
    if (word === undefined) continue
    const bare = word.replace(/^['"]/, '').replace(/['"]$/, '')
    if (KEYWORDS[bare] === true || ALLOWED[bare] === true) continue
    return { tier: 'L1', reason: `program ${bare}` }
  }
  return { tier: 'L0' }
}

/**
 * L0 only takes the simplest Python: one single-line `-c` or a script path.
 * `-m`, stdin, multi-line heredocs, flags and third-party imports all need the
 * real CPython on L1 — monty's `-m`/venv/pip story is what agents trip over.
 */
function classifyPython(command: string): Classification {
  if (command.includes('\n')) return { tier: 'L1', reason: 'python multi-line' }
  if (/[|;&]/.test(command)) return { tier: 'L1', reason: 'python compound line' }
  if (/(?:^|\s)-m(?:\s|$)/.test(command)) return { tier: 'L1', reason: 'python -m' }
  if (/(?:^|\s)-[iq](?:\s|$)/.test(command)) return { tier: 'L1', reason: 'python flag' }
  const inline = /(?:^|\s)-c(?:\s|$)/.test(command)
  if (!inline) {
    // A script path only; `python3 -` or extra words go to L1.
    const words = command.trim().split(/\s+/)
    const script = words.find((word) => word.endsWith('.py'))
    if (words.length > 2 || script === undefined) return { tier: 'L1', reason: 'python invocation' }
  }
  const imports = [...command.matchAll(/(?:^|[;'"\n])\s*(?:from\s+([A-Za-z_][\w.]*)\s+import|import\s+([A-Za-z_][\w.]*(?:\s*,\s*[A-Za-z_][\w.]*)*))/gm)]
  for (const match of imports) {
    const modules = (match[1] ?? match[2] ?? '').split(/[,\s]+/).filter(Boolean)
    for (const module of modules) {
      const root = module.split('.')[0] ?? module
      if (MONTY_MODULES[root] !== true) return { tier: 'L1', reason: `python import ${root}` }
    }
  }
  return { tier: 'L0' }
}

interface L0Options {
  mounts: MountView[]
  config: SandboxdConfig
  containerId?: string
}

/** One task's in-process terminal: virtual shell over the host-backed VFS. */
export class L0Sandbox {
  readonly workspace: Workspace
  readonly #session: Session
  readonly #name: string
  closed = false

  private constructor(workspace: Workspace, session: Session, name: string) {
    this.workspace = workspace
    this.#session = session
    this.#name = name
  }

  static async create(options: L0Options): Promise<L0Sandbox> {
    const mounts: Record<string, [DiskVFS, 'exec' | 'read']> = {}
    for (const mount of options.mounts) {
      if (mount.mountPath === '/home' || mount.mountPath === '/task') {
        mounts[mount.mountPath] = [new DiskVFS({ root: mount.hostPath }), 'exec']
      }
      else if (mount.mountPath === '/project' && mount.mode === 'ro') {
        mounts[mount.mountPath] = [new DiskVFS({ root: mount.hostPath }), 'read']
      }
      else if (mount.mountPath.startsWith('/shared') && mount.mode === 'ro') {
        mounts[mount.mountPath] = [new DiskVFS({ root: mount.hostPath }), 'read']
      }
    }
    const domains = [...options.config.l0NetworkAllow]
    const search = searchAuthority(options.config.searxngUrl)
    if (search !== '') domains.push(search)
    const profile = SessionProfile({
      cwd: '/task',
      network: { allowed_domains: [...new Set(domains)] },
      paths: { hide: ['/.env', '/home/.env', '/task/.env'] },
      commands: { '*': 'deny', ...Object.fromEntries(SAFE.map((name) => [name, 'allow'])) },
    })
    const workspace = new Workspace(mounts, {
      mode: 'exec',
      profiles: { agent: profile },
      machines: {
        py: { provider: 'in_process', runtime: 'monty', captures: ['python', 'python3', '@python'] },
        ...(options.containerId
          ? { box: { provider: 'docker', container: options.containerId, captures: ['@external'] } }
          : {}),
      },
    })
    const session = await workspace.session('agent', { profile: 'agent' })
    // Legacy tools address the tree as /workspace; the container binds both
    // spellings, the L0 namespace aliases it.
    await session.shell('mkdir -p /tmp; ln -sfn /task /workspace').catch(() => undefined)
    return new L0Sandbox(workspace, session, `l0-${Date.now().toString(36)}`)
  }

  get name(): string {
    return this.#name
  }

  async exec(command: string, options: { cwd?: string; env?: Record<string, string>; signal?: AbortSignal }): Promise<{
    exitCode: number
    stdout: string
    stderr: string
  }> {
    const result = await this.#session.shell(command, {
      cwd: options.cwd,
      env: options.env,
      signal: options.signal,
    })
    return { exitCode: result.exitCode, stdout: result.stdoutText, stderr: result.stderrText }
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    await this.workspace.close().catch(() => undefined)
    await this.workspace.delete().catch(() => undefined)
  }
}
