import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { expect, it } from 'vitest'

import { loadConfig } from '../src/config.js'

it('fails production startup when the connector key file is unreadable', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-key-'))
  const env = { NODE_ENV: 'production', API_KEY: 'x'.repeat(16), MODEL_API_KEY: 'm', DATA_DIR: dir, CONNECTORS_KEY_FILE: path.join(dir, 'missing.key') }
  expect(() => loadConfig(env)).toThrow(/connector/i)
  const key = path.join(dir, 'connectors.key')
  await writeFile(key, Buffer.alloc(32, 1).toString('base64'))
  expect(loadConfig({ ...env, CONNECTORS_KEY_FILE: key }).connectorsKey).not.toBe('')
  await rm(dir, { recursive: true, force: true })
})
