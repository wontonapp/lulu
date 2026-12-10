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

it('fails production startup when the gateway is on but its egress proxy is absent', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-key-'))
  const key = path.join(dir, 'connectors.key')
  await writeFile(key, Buffer.alloc(32, 1).toString('base64'))
  const env = { NODE_ENV: 'production', API_KEY: 'x'.repeat(16), MODEL_API_KEY: 'm', MODEL_ADMIN_API_KEY: 'a', DATA_DIR: dir, CONNECTORS_KEY_FILE: key }
  expect(() => loadConfig(env)).toThrow(/MAGPIE_EGRESS_URL/)
  expect(loadConfig({ ...env, MAGPIE_EGRESS_URL: 'http://172.17.0.1:3439' }).modelEgressProxy).toBe('http://172.17.0.1:3439')
  await rm(dir, { recursive: true, force: true })
})

it('refuses CONNECTOR_ALLOW_PRIVATE=1 in production', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-key-'))
  const key = path.join(dir, 'connectors.key')
  await writeFile(key, Buffer.alloc(32, 1).toString('base64'))
  const env = { NODE_ENV: 'production', API_KEY: 'x'.repeat(16), MODEL_API_KEY: 'm', DATA_DIR: dir, CONNECTORS_KEY_FILE: key, MAGPIE_EGRESS_URL: 'http://172.17.0.1:3439', CONNECTOR_ALLOW_PRIVATE: '1' }
  expect(() => loadConfig(env)).toThrow(/CONNECTOR_ALLOW_PRIVATE/)
  await rm(dir, { recursive: true, force: true })
})
