import { chmod, lstat, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import type { ApiConfig } from '../src/config.js'
import { Paths } from '../src/paths.js'
import { executeTool, type ToolContext } from '../src/tools.js'

const dirs: string[] = []

async function workspace(): Promise<{ paths: Paths; taskDir: string; outside: string; canary: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'atelier-link-root-'))
  const outside = await mkdtemp(path.join(os.tmpdir(), 'atelier-link-outside-'))
  dirs.push(root, outside)
  const paths = new Paths({ storageRoot: root } as ApiConfig)
  const taskDir = await paths.ensure('u1', 't1')
  const canary = path.join(outside, 'canary.txt')
  await writeFile(canary, 'HOST-CANARY\n')
  await chmod(canary, 0o640)
  return { paths, taskDir, outside, canary }
}

function context(paths: Paths): ToolContext {
  return {
    taskId: 't1',
    userId: 'u1',
    timezone: 'Asia/Shanghai',
    config: {} as ToolContext['config'],
    paths,
    exec: {} as ToolContext['exec'],
    preview: {} as ToolContext['preview'],
    signal: new AbortController().signal,
    publish: async () => undefined,
    plan: { replace: async () => undefined, update: async () => undefined },
    ask: async () => undefined,
    remember: async () => undefined,
    finish: async () => undefined,
    recordDeliverable: () => undefined,
  }
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('paths through symlinks', () => {
  it('reads through a link that stays inside the task', async () => {
    const { paths, taskDir } = await workspace()
    await writeFile(path.join(taskDir, 'real.txt'), 'inside')
    await symlink(path.join(taskDir, 'real.txt'), path.join(taskDir, 'alias.txt'))
    expect((await paths.read('u1', 't1', 'alias.txt')).text).toBe('inside')
    expect((await executeTool('file.read', { path: 'alias.txt' }, context(paths)) as { text: string }).text).toBe('inside')
  })

  it('lists a link that stays inside and hides one that points outside', async () => {
    const { paths, taskDir, canary } = await workspace()
    await writeFile(path.join(taskDir, 'real.txt'), 'inside')
    await symlink(path.join(taskDir, 'real.txt'), path.join(taskDir, 'alias.txt'))
    await symlink(canary, path.join(taskDir, 'leak.txt'))
    const names = (await paths.list('u1', 't1', '')).map((entry) => entry.name)
    expect(names).toContain('alias.txt')
    expect(names).not.toContain('leak.txt')
  })

  it('refuses file.read for a link that points outside', async () => {
    const { paths, taskDir, canary } = await workspace()
    await symlink(canary, path.join(taskDir, 'leak.txt'))
    await expect(executeTool('file.read', { path: 'leak.txt' }, context(paths))).rejects.toThrow(
      'leak.txt 指向任务目录外面（符号链接），没有读；让用户重新上传一份，或把文件复制进任务。',
    )
  })

  it('refuses deliver for an outside link', async () => {
    const { paths, taskDir, canary } = await workspace()
    await symlink(canary, path.join(taskDir, 'leak.txt'))
    await expect(paths.deliver('u1', 't1', 'leak.txt', 'leak.txt')).rejects.toThrow('points outside')
    expect((await lstat(canary)).mode & 0o777).toBe(0o640)
  })

  it('delivers an inside link as a regular file', async () => {
    const { paths, taskDir } = await workspace()
    await writeFile(path.join(taskDir, 'real.txt'), 'inside')
    await symlink(path.join(taskDir, 'real.txt'), path.join(taskDir, 'alias.txt'))
    const delivered = await paths.deliver('u1', 't1', 'alias.txt', 'alias.txt')
    const info = await lstat(delivered.path)
    expect(info.isFile()).toBe(true)
    expect(await readFile(delivered.path, 'utf8')).toBe('inside')
  })

  it('writes a new regular file instead of following an outside link', async () => {
    const { paths, taskDir, canary } = await workspace()
    await symlink(canary, path.join(taskDir, 'leak.txt'))
    await paths.write('u1', 't1', 'leak.txt', 'LOCAL\n')
    expect(await readFile(canary, 'utf8')).toBe('HOST-CANARY\n')
    expect(await readFile(path.join(taskDir, 'leak.txt'), 'utf8')).toBe('LOCAL\n')
    expect((await lstat(path.join(taskDir, 'leak.txt'))).isFile()).toBe(true)
  })

  it('writes a new file under a directory link that stays inside', async () => {
    const { paths, taskDir } = await workspace()
    await symlink(taskDir, path.join(taskDir, 'room'))
    await paths.write('u1', 't1', 'room/new.txt', 'ok')
    expect(await readFile(path.join(taskDir, 'new.txt'), 'utf8')).toBe('ok')
  })

  it('refuses file.read for a linked Office file before sniffing it', async () => {
    const { paths, taskDir } = await workspace()
    const office = path.join(import.meta.dirname, 'fixtures', 'office.xlsx')
    await symlink(office, path.join(taskDir, '报价单.xlsx'))
    await expect(executeTool('file.read', { path: '报价单.xlsx' }, context(paths))).rejects.toThrow('指向任务目录外面')
  })
})
