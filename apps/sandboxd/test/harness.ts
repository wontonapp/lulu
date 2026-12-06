import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

import type { FastifyInstance } from 'fastify'

import { loadConfig, type SandboxdConfig } from '../src/config.ts'
import { DockerBox } from '../src/docker.ts'
import { Pool } from '../src/pool.ts'
import { buildServer } from '../src/server.ts'

export const IMAGE = process.env.SANDBOX_TEST_IMAGE ?? 'demo-atelier-sandbox:dev'
export const KEY = 'sandboxd-test-key'

export interface Answer {
  status: number
  json: Record<string, any>
}

export interface Harness {
  pool: Pool
  docker: DockerBox
  instance: string
  storageRoot: string
  url: string
  request: (method: string, pathname: string, body?: unknown) => Promise<Answer>
  stateOf: (taskId: string) => Promise<string | undefined>
  close: () => Promise<void>
}
export interface HarnessOptions {
  warm?: { L1: number; L2: number }
  limits?: Partial<SandboxdConfig['limits']>
}

async function testConfig(keyFile: string): Promise<SandboxdConfig> {
  const previous = process.env.SANDBOXD_KEY_FILE
  process.env.SANDBOXD_KEY_FILE = keyFile
  try {
    return loadConfig()
  } finally {
    if (previous === undefined) delete process.env.SANDBOXD_KEY_FILE
    else process.env.SANDBOXD_KEY_FILE = previous
  }
}

export async function sandboxRuntime(): Promise<boolean> {
  const keyFile = path.join(await mkdtemp(path.join(os.tmpdir(), 'sandboxd-probe-')), 'key')
  await writeFile(keyFile, KEY)
  const probe = new DockerBox({ ...(await testConfig(keyFile)), key: KEY })
  const ping = await probe.ping()
  const runtimes = await probe.runtimes()
  const images = await probe.raw.listImages({ filters: { reference: [IMAGE] } })
  return ping && Object.values(runtimes).every(Boolean) && images.length > 0
}

/** A whole daemon on a throwaway port and storage root, with the same code path as production. */
export async function startHarness(idlePauseMs: number, options: HarnessOptions = {}): Promise<Harness> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sandboxd-test-'))
  const keyFile = path.join(root, 'key')
  await writeFile(keyFile, KEY)
  const freePort = Promise.withResolvers<number>()
  const probe = net.createServer()
  probe.on('error', freePort.reject)
  probe.listen(0, '127.0.0.1', () => {
    const address = probe.address()
    if (!address || typeof address === 'string') {
      freePort.reject(new Error('no test port'))
      return
    }
    probe.close(() => freePort.resolve(address.port))
  })
  const port = await freePort.promise
  const defaults = await testConfig(keyFile)
  // Every run gets its own namespace label, so sweeps in tests and in a
  // production daemon never delete each other's containers.
  const instance = `r6-${randomUUID().slice(0, 8)}`
  const config: SandboxdConfig = {
    ...defaults,
    key: KEY,
    port,
    instance,
    image: IMAGE,
    storageRoot: path.join(root, 'storage'),
    mirageStateDir: path.join(root, 'mirage'),
    idlePauseMs,
    idleDestroyMs: 300_000,
    // Tests run beside other work; the production 8 GiB reserve would refuse
    // every container on a loaded box.
    limits: { ...defaults.limits, hostReserveMemoryMb: 0, hostMaxLoadRatio: 8, ...options.limits },
    warm: options.warm ?? { L1: 0, L2: 0 },
  }
  const docker = new DockerBox(config)
  const pool = new Pool(config, docker)
  const app: FastifyInstance = buildServer({ config, docker, pool, mirage: true })
  await app.listen({ host: '127.0.0.1', port })
  const base = `http://127.0.0.1:${port}`

  const request = async (method: string, pathname: string, body?: unknown): Promise<Answer> => {
    const response = await fetch(`${base}${pathname}`, {
      method,
      headers: { 'x-sandbox-key': KEY, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: response.status, json: (await response.json().catch(() => ({}))) as Record<string, any> }
  }

  return {
    pool,
    docker,
    instance,
    storageRoot: path.join(root, 'storage'),
    url: base,
    request,
    stateOf: async (taskId) => {
      const { json } = await request('GET', '/stats')
      const found = (json.sandboxes ?? []).find((item: { taskId: string }) => item.taskId === taskId)
      return found?.state as string | undefined
    },
    close: async () => {
      await Promise.allSettled([app.close(), pool.shutdown()])
      // A failed test can leave a container behind; the instance label bounds
      // the cleanup to this run.
      const left = await docker.raw
        .listContainers({ all: true, filters: { label: [`demo-atelier.instance=${instance}`] } })
        .catch(() => [])
      await Promise.all(left.map((container) => docker.remove(container.Id)))
      await rm(root, { recursive: true, force: true })
    },
  }
}

/** Polls `check` every 250 ms; true as soon as it answers true. */
export async function eventually(check: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return true
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  return check()
}
