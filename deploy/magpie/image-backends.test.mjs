import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'image-backends.mjs')
const device = 'gpu-a'
const source = JSON.stringify([{ id: `${device}-img`, label: `${device} · 生图`, device, size: '2048x2048', maxConcurrent: 1, extra: { steps: 6 }, baseUrl: 'http://old', apiKey: 'stale' }])
const env = {
  ...process.env,
  ATELIER_IMAGE_BACKENDS: source,
  IMAGE_BASE_URL: 'http://gateway',
  IMAGE_KEY_FILE: '/key',
  IMAGE_MODEL: 'image/model',
  IMAGE_HEALTH: 'http://health',
}

test('keeps identity fields and only replaces the transport', () => {
  const result = spawnSync(process.execPath, [script], { env, encoding: 'utf8' })
  assert.equal(result.status, 0)
  assert.deepEqual(JSON.parse(result.stdout), [{
    id: `${device}-img`, label: `${device} · 生图`, device, size: '2048x2048', maxConcurrent: 1, extra: { steps: 6 },
    baseUrl: 'http://gateway', apiKeyFile: '/key', model: 'image/model', healthUrl: 'http://health',
  }])
})

test('rejects an empty backend list', () => {
  const result = spawnSync(process.execPath, [script], { env: { ...env, ATELIER_IMAGE_BACKENDS: '[]' }, encoding: 'utf8' })
  assert.notEqual(result.status, 0)
})
