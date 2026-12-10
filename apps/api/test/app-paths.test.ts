import { mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

const apps: BuiltApp[] = []

afterEach(async () => {
  for (const app of apps) await app.app.close().catch(() => undefined)
  apps.length = 0
})

async function open(dataDir: string | undefined, extra: Record<string, unknown> = {}): Promise<BuiltApp> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-paths-'))
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  const built = await buildApp({
    config: { ...(dataDir === undefined ? {} : { dataDir }), adminPasswordFile: passwordFile, testDefaults: true, ...extra },
    logger: false,
  })
  apps.push(built)
  return built
}

describe('a test-chosen data directory', () => {
  it('moves the files derived from it', async () => {
    const dir = path.join(os.tmpdir(), `atelier-paths-${process.pid}`)
    const built = await open(dir)
    expect(built.config.dbPath).toBe(path.join(dir, 'atelier.db'))
    expect(built.config.previewMapPath).toBe(path.join(dir, 'previews.json'))
    expect(built.config.artifactsDir).toBe(path.join(dir, 'artifacts'))
  })

  it('keeps paths a test names explicitly', async () => {
    const dir = path.join(os.tmpdir(), `atelier-paths-${process.pid}`)
    const map = path.join(dir, 'my-map.json')
    const built = await open(dir, { previewMapPath: map })
    expect(built.config.previewMapPath).toBe(map)
  })
})
