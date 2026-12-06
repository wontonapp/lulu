import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { expect, it } from 'vitest'

import { ExecClient as Exec } from '../src/exec.js'

it('refuses the local fallback when the caller requires a sandbox', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-exec-'))
  const paths = {
    ensure: async () => undefined,
    task: () => dir,
    home: () => dir,
    shared: () => dir,
    resolve: (_user: string, _task: string, child: string) => path.join(dir, child),
  }
  const exec = new Exec({ execUrl: 'http://127.0.0.1:1', execProbeMs: 100, execLocalFallback: true } as never, paths as never)
  await expect(exec.run({ taskId: 't', userId: 'u', command: 'echo hi', timeoutMs: 5_000 }, 'sandbox')).rejects.toMatchObject({ category: 'sandbox_unavailable' })
  const local = await exec.run({ taskId: 't', userId: 'u', command: 'echo hi', timeoutMs: 5_000 }, 'any')
  expect(local).toMatchObject({ mode: 'local', exitCode: 0 })
  await rm(dir, { recursive: true, force: true })
})
