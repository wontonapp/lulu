import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

// These boot full apps; a loaded box can stretch a single case past 30s.
vi.setConfig({ testTimeout: 60_000 })

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async () => ({ status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }),
}))

const dirs: string[] = []
const apps: BuiltApp[] = []

async function harness(): Promise<BuiltApp> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-sandbox-entry-'))
  dirs.push(dir)
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  const built = await buildApp({
    config: {
      dataDir: path.join(dir, 'data'),
      storageRoot: path.join(dir, 'storage'),
      artifactsDir: path.join(dir, 'artifacts'),
      dbPath: path.join(dir, 'test.db'),
      sessionSecret: 's',
      previewSecret: 'p',
      apiKey: 'k',
      adminPasswordFile: passwordFile,
      modelApiKey: 'test',
      publicEgressOverride: '8.8.8.8',
      edgeSecret: 'edge',
      testDefaults: false,
    },
    logger: false,
  })
  await built.app.ready()
  apps.push(built)
  return built
}

afterEach(async () => {
  for (const app of apps.splice(0)) await app.app.close().catch(() => undefined)
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('sandbox source guard', () => {
  it('refuses bare sandbox sources but keeps loopback and nginx traffic', async () => {
    const built = await harness()
    const source = (remoteAddress: string, headers: Record<string, string> = {}) =>
      built.app.inject({ method: 'GET', url: '/api/config', remoteAddress, headers })
    expect((await source('172.30.0.5')).statusCode).toBe(403)
    expect((await source('10.230.0.9')).statusCode).toBe(403)
    expect((await source('172.30.0.5', { 'x-zing-edge': 'edge' })).statusCode).toBe(200)
    expect((await source('127.0.0.1')).statusCode).toBe(200)
  }, 180_000)
})
