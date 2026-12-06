import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import type { SandboxdConfig } from '../src/config.js'
import { L0Sandbox } from '../src/l0.js'

let dir = ''
let sandbox: L0Sandbox | undefined

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-l0-tz-'))
  sandbox = await L0Sandbox.create({
    mounts: [{ hostPath: dir, mountPath: '/task', mode: 'rw' }],
    config: { l0NetworkAllow: [], searxngUrl: 'http://127.0.0.1:1' } as SandboxdConfig,
  })
})

afterAll(async () => {
  await sandbox?.close()
  await rm(dir, { recursive: true, force: true })
})

describe('L0 timezone', () => {
  it('renders date and python wall time in TZ', async () => {
    if (!sandbox) return
    const date = await sandbox.exec('date', { env: { TZ: 'Asia/Shanghai' } })
    expect(date.exitCode).toBe(0)
    expect(date.stdout).toContain('CST')

    const python = await sandbox.exec(
      "python3 -c 'from datetime import datetime; print(datetime.now().strftime(\"%H:%M\"))'",
      { env: { TZ: 'Asia/Shanghai' } },
    )
    expect(python.exitCode).toBe(0)
    expect(python.stdout.trim()).toMatch(/^\d{2}:\d{2}$/)
  })
})
