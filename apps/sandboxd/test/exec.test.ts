import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import Docker from 'dockerode'

import { ContainerExec, ExecCancelled } from '../src/exec.ts'

const IMAGE = process.env.SANDBOX_TEST_IMAGE ?? 'demo-atelier-sandbox:dev'
const socket = '/var/run/docker.sock'

let docker: Docker
let containerId: string | undefined
let available = true

beforeAll(async () => {
  try {
    docker = new Docker({ socketPath: socket })
    await docker.ping()
    const images = await docker.listImages({ filters: { reference: [IMAGE] } })
    if (images.length === 0) throw new Error(`missing image ${IMAGE}`)
    const container = await docker.createContainer({
      Image: IMAGE,
      Cmd: ['/bin/bash', '-c', 'sleep infinity'],
      User: '10001:10001',
    })
    await container.start()
    containerId = container.id
    const exec = new ContainerExec(docker)
    for (let attempt = 0; attempt < 60; attempt += 1) {
      if (await exec.probe(container.id)) return
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    throw new Error('test container never answered')
  } catch (error) {
    available = false
    console.warn(`exec tests skipped: ${error instanceof Error ? error.message : String(error)}`)
  }
}, 60_000)

afterAll(async () => {
  if (containerId) await docker.getContainer(containerId).remove({ force: true }).catch(() => undefined)
})

describe('container exec', () => {
  it('waits for a slow command and returns every line', async () => {
    if (!available || !containerId) return
    const exec = new ContainerExec(docker)
    const started = Date.now()
    const outcome = await exec.run(containerId, 'for i in 1 2 3; do echo line-$i; sleep 1; done', {
      timeoutMs: 30_000,
      maxBytes: 65_536,
    })
    const elapsed = Date.now() - started
    expect(outcome.exitCode).toBe(0)
    expect(outcome.stdout).toContain('line-1')
    expect(outcome.stdout).toContain('line-2')
    expect(outcome.stdout).toContain('line-3')
    // The pre-fix stream ended after ~2 s with the loop still running.
    expect(elapsed).toBeGreaterThanOrEqual(2_500)
  }, 30_000)

  it('reports the real exit code', async () => {
    if (!available || !containerId) return
    const exec = new ContainerExec(docker)
    const outcome = await exec.run(containerId, 'echo before; exit 7', { timeoutMs: 15_000, maxBytes: 4096 })
    expect(outcome.exitCode).toBe(7)
    expect(outcome.stdout).toBe('before\n')
  }, 20_000)

  it('cancels the whole process group', async () => {
    if (!available || !containerId) return
    const exec = new ContainerExec(docker)
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 500)
    await expect(
      exec.run(containerId, 'sleep 20; echo late', { timeoutMs: 30_000, maxBytes: 4096, signal: controller.signal }),
    ).rejects.toBeInstanceOf(ExecCancelled)
    // The group is gone, not merely orphaned.
    const probe = await exec.run(containerId, 'pgrep -fx "sleep 20" || true', { timeoutMs: 10_000, maxBytes: 4096 })
    expect(probe.stdout.trim()).toBe('')
  }, 20_000)

  it('runs with the caller timezone', async () => {
    if (!available || !containerId) return
    const exec = new ContainerExec(docker)
    const date = await exec.run(containerId, 'date', { timeoutMs: 10_000, maxBytes: 4096, env: { TZ: 'Asia/Shanghai' } })
    expect(date.stdout).toContain('CST')
    const python = await exec.run(containerId, "python3 -c 'from datetime import datetime; print(datetime.now().astimezone().tzname())'", {
      timeoutMs: 10_000,
      maxBytes: 4096,
      env: { TZ: 'Asia/Shanghai' },
    })
    expect(python.stdout.trim()).toBe('CST')
  }, 20_000)
})
