import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import fc from 'fast-check'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100
let dir: string
let built: BuiltApp

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'r34-encoded-'))
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  built = await buildApp({
    logger: false,
    config: {
      dataDir: path.join(dir, 'data'),
      storageRoot: path.join(dir, 'storage'),
      artifactsDir: path.join(dir, 'artifacts'),
      dbPath: path.join(dir, 'test.db'),
      sessionSecret: 'test-session-secret',
      previewSecret: 'test-preview-secret',
      apiKey: 'test-ops-key',
      adminPasswordFile: passwordFile,
      publicEgressOverride: '8.8.8.8',
      testDefaults: true,
    },
  })
  await built.app.ready()
})

afterAll(async () => {
  await built.app.close()
  await rm(dir, { recursive: true, force: true })
})

const slug = fc.array(fc.stringMatching(/^[a-z0-9-]{1,10}$/), { minLength: 1, maxLength: 3 }).map((parts) => parts.join('/'))
const ESCAPES = ['%61', '%2f', '%20', '%41', '%7e', '%00']

describe('paths with percent encoding', () => {
  it('are rejected with encoded_path wherever the escape sits', async () => {
    await fc.assert(
      fc.asyncProperty(slug, fc.constantFrom(...ESCAPES), fc.nat({ max: 1_000 }), async (rest, escape, position) => {
        const plain = `/api/${rest}`
        const at = 5 + (position % Math.max(1, plain.length - 4))
        const url = `${plain.slice(0, at)}${escape}${plain.slice(at)}`
        const response = await built.app.inject({ method: 'GET', url, headers: { host: 'localhost:3020' } })
        expect(response.statusCode, url).toBe(400)
        expect(response.json()).toMatchObject({ error: { code: 'encoded_path' } })
      }),
      { numRuns: Math.max(10, Math.floor(RUNS / 4)) },
    )
  })

  it('plain paths fall through to routing, not encoded_path', async () => {
    await fc.assert(
      fc.asyncProperty(slug, async (rest) => {
        const url = `/api/${rest}`
        const response = await built.app.inject({ method: 'GET', url, headers: { host: 'localhost:3020' } })
        if (response.statusCode === 400) expect(response.json()).not.toMatchObject({ error: { code: 'encoded_path' } })
      }),
      { numRuns: Math.max(10, Math.floor(RUNS / 4)) },
    )
  })
  it('an invalid UTF-8 escape is still a 400', async () => {
    const response = await built.app.inject({ method: 'GET', url: '/api/%FF', headers: { host: 'localhost:3020' } })
    expect(response.statusCode).toBe(400)
  })


  it('a broken escape that decodeURI leaves alone is not encoded_path', async () => {
    const response = await built.app.inject({ method: 'GET', url: '/api/%zz', headers: { host: 'localhost:3020' } })
    if (response.statusCode === 400) expect(response.json()).not.toMatchObject({ error: { code: 'encoded_path' } })
  })

  it('query strings may keep percent escapes', async () => {
    const response = await built.app.inject({ method: 'GET', url: '/api/config?next=%2Ft%2F1&q=a%20b', headers: { host: 'localhost:3020' } })
    expect(response.statusCode).not.toBe(400)
  })
})
