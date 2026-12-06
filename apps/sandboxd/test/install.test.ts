import { mkdtemp, rm, stat } from 'node:fs/promises'
import { request } from 'node:http'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { SandboxdConfig } from '../src/config.js'
import { InstallBroker, PAUSED_REPLY, type InstallEndpoint } from '../src/install.js'

let dir = ''
let broker: InstallBroker
let endpoint: InstallEndpoint

/** POSTs one request like /opt/sandbox/bin/{uv,pnpm} does. */
function post(tool: string, args: string[]): Promise<{ code: number; text: string }> {
  const body = JSON.stringify({ tool, cwd: '/task', args })
  const url = new URL(endpoint.url)
  const done = Promise.withResolvers<{ code: number; text: string }>()
  const call = request(
    { host: url.hostname, port: url.port, path: '/run', method: 'POST', agent: false, headers: { 'x-atelier-token': endpoint.token } },
    (response) => {
      let text = ''
      response.on('data', (chunk) => (text += chunk))
      response.on('end', () => done.resolve({ code: Number(text.slice(text.lastIndexOf('@@EXIT@@ ') + 9)), text }))
    },
  )
  call.on('error', done.reject)
  call.end(body)
  return done.promise
}

beforeAll(async () => {
  // tmpfs (/tmp) has no reflink; keep the fixture on the repo filesystem.
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-install-'))
  broker = new InstallBroker({ storageRoot: dir } as SandboxdConfig)
  endpoint = await broker.start('127.0.0.1')
})

afterAll(async () => {
  await endpoint?.close()
  await rm(dir, { recursive: true, force: true })
})

describe('paused install broker', () => {
  it('has a fixed pause notice and a failing exit code', () => {
    expect(PAUSED_REPLY).toContain('装包功能暂停')
  })

  it('answers every request with the paused notice and a failure code', async () => {
    for (const [tool, args] of [['uv', ['run', 'python', '-c', 'print(1)']], ['pnpm', ['dlx', 'cowsay', 'hi']]] as const) {
      const result = await post(tool, args)
      expect(result.code).toBe(1)
      expect(result.text).toContain('装包功能暂停')
    }
  }, 10_000)

  it('still prepares the shared cache directories', async () => {
    await expect(stat(path.join(dir, 'cache/uv'))).resolves.toBeTruthy()
    await expect(stat(path.join(dir, 'cache/envs'))).resolves.toBeTruthy()
  })
})
