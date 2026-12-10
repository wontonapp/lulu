import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

const closers: (() => Promise<void>)[] = []

async function harness(logs: string[]): Promise<BuiltApp> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-bytes-'))
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  const built = await buildApp({
    config: {
      dataDir: path.join(dir, 'data'),
      storageRoot: path.join(dir, 'storage'),
      artifactsDir: path.join(dir, 'artifacts'),
      dbPath: path.join(dir, 'test.db'),
      sessionSecret: 'test-session-secret',
      previewSecret: 'test-preview-secret',
      apiKey: 'test-ops-key',
      adminPasswordFile: passwordFile,
      modelApiKey: 'test',
      execUrl: 'http://127.0.0.1:1',
      pushProxy: '',
    },
    logger: { level: 'info', stream: { write: (line: string) => logs.push(line) } },
  })
  await built.app.ready()
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  return built
}

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

describe('response bytes log', () => {
  it('records the response content length', async () => {
    const logs: string[] = []
    const built = await harness(logs)
    const response = await built.app.inject({ method: 'GET', url: '/api/healthz' })
    await new Promise((resolve) => setImmediate(resolve))
    const line = logs
      .map((entry) => JSON.parse(entry) as { msg?: string; req?: { url?: string }; res?: { bytes?: number; stream?: boolean } })
      .findLast((entry) => entry.msg === 'request completed')
    expect(line?.res?.bytes).toBe(Buffer.byteLength(response.body))
    expect(line?.res?.stream).toBeUndefined()
  })
})
