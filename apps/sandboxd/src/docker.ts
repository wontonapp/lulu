import { chmod, mkdir } from 'node:fs/promises'
import path from 'node:path'

import Docker from 'dockerode'

import type { MountView, Tier } from '@atelier/sandbox'

import type { SandboxdConfig } from './config.js'
import { InstallBroker, type InstallEndpoint } from './install.js'

export interface CreateSpec {
  taskId: string
  userId: string
  tier: Exclude<Tier, 'L0'>
  cpu: number
  memoryMb: number
  mounts: MountView[]
  /** Host staging dir bound at /slot; the claim re-points its symlinks per task. */
  slot?: string
  /** Loopback port mapping for the preview server (8080). */
  publishPreview: boolean
}

export interface CreatedContainer {
  id: string
  name: string
  /** Container IP on the internal sandbox network; ports are not published. */
  host: string
  previewPort: number | null
  cdpPort: number | null
  install?: InstallEndpoint
}

const GIB = 1024 * 1024 * 1024

/** headless-shell binds CDP to loopback only; this forwards the published port. */
const CDP_PROXY = `
const net = require('node:net')
net.createServer((client) => {
  const upstream = net.connect(9222, '127.0.0.1')
  client.pipe(upstream).pipe(client)
  const end = () => { client.destroy(); upstream.destroy() }
  client.on('error', end); upstream.on('error', end)
}).listen(9223, '0.0.0.0')
`

/**
 * Containers run as the image's 10001 user with every capability dropped: the
 * binding storage trees are mode 0777/0666, so uid 10001 writes them without
 * DAC override. Rootfs is read-only; only /tmp, the mounted trees and a warm
 * container's /slot staging dir are writable.
 */
export class DockerBox {
  readonly #docker: Docker
  readonly #cfg: SandboxdConfig

  constructor(cfg: SandboxdConfig) {
    this.#cfg = cfg
    this.#docker = new Docker({ socketPath: '/var/run/docker.sock' })
  }

  get raw(): Docker {
    return this.#docker
  }

  async ping(): Promise<boolean> {
    try {
      await this.#docker.ping()
      return true
    } catch {
      return false
    }
  }

  async runtimes(): Promise<Record<string, boolean>> {
    try {
      const info = await this.#docker.info()
      const names = Object.keys(info.Runtimes ?? {})
      return {
        [this.#cfg.runtimes.L1]: names.includes(this.#cfg.runtimes.L1),
        [this.#cfg.runtimes.L2]: names.includes(this.#cfg.runtimes.L2),
      }
    } catch {
      return { [this.#cfg.runtimes.L1]: false, [this.#cfg.runtimes.L2]: false }
    }
  }

  #network: Promise<void> | undefined

  ensureNetwork(): Promise<void> {
    this.#network ??= (async () => {
      try {
        await this.#docker.getNetwork(this.#cfg.network).inspect()
      } catch {
        await this.#docker.createNetwork({
          Name: this.#cfg.network,
          Driver: 'bridge',
          Labels: { 'demo-atelier.component': 'sandbox-network' },
          IPAM: { Config: [{ Subnet: this.#cfg.networkSubnet, Gateway: this.#cfg.networkGateway }] },
          Options: {},
          Internal: true,
        })
      }
    })()
    return this.#network
  }

  #gateway: Promise<string> | undefined

  #gatewayIp(): Promise<string> {
    this.#gateway ??= (async () => {
      const network = await this.#docker.getNetwork(this.#cfg.network).inspect()
      const gateway = network.IPAM?.Config?.[0]?.Gateway
      if (!gateway) throw new Error('sandbox network has no gateway')
      return gateway
    })()
    return this.#gateway
  }

  async create(spec: CreateSpec): Promise<CreatedContainer> {
    await this.ensureNetwork()
    const slug = this.#cfg.instance.replace(/[^A-Za-z0-9_.-]/g, '-').slice(0, 24)
    const name = `demo-atelier-sbx-${slug}-${spec.taskId.slice(0, 40)}-${Date.now().toString(36)}`
    const runtime = spec.tier === 'L2' ? this.#cfg.runtimes.L2 : this.#cfg.runtimes.L1
    const binds = spec.slot
      ? // A warm container keeps one mount set for every task: /slot holds
        // symlinks to the claimed task's trees, /storage is their root.
        [`${spec.slot}:/slot:rw`, `${this.#cfg.storageRoot}:/storage:rw`, `${path.join(this.#cfg.storageRoot, 'shared')}:/shared:ro`]
      : spec.mounts.map((mount) => `${mount.hostPath}:${mount.mountPath}:${mount.mode}`)
    // Host-written package caches are mounted read-only; the per-user env is the
    // only writable package tree and lives outside the quota.
    const cache = path.join(this.#cfg.storageRoot, 'cache')
    const env = path.join(cache, 'envs', spec.userId)
    const site = path.join(env, 'lib', 'python3.11', 'site-packages')
    // P0: the host-side install broker is paused until its argument surface is
    // tightened; the cache dirs stay ready for the next version.
    const broker = new InstallBroker(this.#cfg)
    await broker.prepare()
    await mkdir(site, { recursive: true, mode: 0o777 })
    const relax = async (dir: string): Promise<void> => {
      await chmod(dir, 0o777).catch(() => undefined)
    }
    for (const dir of [path.join(cache, 'envs'), env, path.join(env, 'lib'), path.join(env, 'lib', 'python3.11'), site]) await relax(dir)
    binds.push(`${path.join(cache, 'uv')}:/cache/uv:ro`, `${path.join(cache, 'pnpm')}:/cache/pnpm:ro`, `${path.join(cache, 'npm')}:/cache/npm:ro`)
    // A warm container reaches the env through the /venv symlink instead, so
    // the claim can point it at the right user without remounting.
    if (!spec.slot) binds.push(`${env}:/venv:rw`)
    const install = await broker.start(await this.#gatewayIp())
    // The sandbox network is internal, so Docker cannot publish these ports.
    // The daemon reaches the container over the bridge IP instead.
    const exposed: Record<string, object> = {}
    if (spec.publishPreview) exposed['8080/tcp'] = {}
    if (spec.tier === 'L2') exposed['9223/tcp'] = {}
    const cmd =
      spec.tier === 'L2'
        ? ['/bin/bash', '-c', 'umask 000; node /opt/agentd/index.mjs & exec /opt/sandbox/run-browser-container.sh']
        : ['/bin/bash', '-c', 'umask 000; node /opt/agentd/index.mjs & exec sleep infinity']

    let container: Docker.Container
    try {
    container = await this.#docker.createContainer({
      name,
      Image: this.#cfg.image,
      Cmd: cmd,
      User: `${this.#cfg.sandboxUid}:${this.#cfg.sandboxUid}`,
      WorkingDir: '/task',
      Env: [
        'HOME=/home/agent',
        // Package trees: the read-only cache is shared, /venv is the user's
        // copy-on-write environment; neither counts into the home quota.
        'PATH=/opt/sandbox/bin:/opt/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
        'PYTHONPATH=/venv/lib/python3.11/site-packages',
        'UV_LINK_MODE=clone',
        `ATELIER_INSTALL_URL=${install.url}`,
        `ATELIER_INSTALL_TOKEN=${install.token}`,
        'PIP_CACHE_DIR=/tmp/pip-cache',
        'npm_config_cache=/tmp/npm-cache',
        'MPLCONFIGDIR=/tmp/matplotlib-cache',
        'SANDBOX_RUNTIME=kata',
        'PLAYWRIGHT_BROWSERS_PATH=/opt/pw',
        ...(this.#cfg.httpProxy
          ? [
              `HTTP_PROXY=${this.#cfg.httpProxy}`,
              `HTTPS_PROXY=${this.#cfg.httpProxy}`,
              `ALL_PROXY=${this.#cfg.httpProxy}`,
              `http_proxy=${this.#cfg.httpProxy}`,
              `https_proxy=${this.#cfg.httpProxy}`,
              `all_proxy=${this.#cfg.httpProxy}`,
              `NO_PROXY=127.0.0.1,localhost,::1,${this.#cfg.networkGateway},.sslip.io`,
              `no_proxy=127.0.0.1,localhost,::1,${this.#cfg.networkGateway},.sslip.io`,
            ]
          : []),
      ],
      Labels: {
        'demo-atelier.component': 'sandbox',
        'demo-atelier.instance': this.#cfg.instance,
        'demo-atelier.task': spec.taskId,
        'demo-atelier.user': spec.userId,
        'demo-atelier.tier': spec.tier,
      },
      ExposedPorts: exposed,
      HostConfig: {
        Runtime: runtime,
        NanoCpus: Math.round(spec.cpu * 1e9),
        Memory: spec.memoryMb * 1024 * 1024,
        MemorySwap: -1,
        ReadonlyRootfs: true,
        CapDrop: ['ALL'],
        SecurityOpt: ['no-new-privileges'],
        PidsLimit: 512,
        Init: true,
        AutoRemove: false,
        NetworkMode: this.#cfg.network,
        Dns: this.#cfg.dnsServers,
        ExtraHosts: [`s-${spec.taskId}.${this.#cfg.hostIp}.sslip.io:172.30.0.1`],
        Binds: binds,
        Tmpfs: { '/tmp': 'rw,nosuid,nodev,size=256m' },
      },
    })
    await container.start()
    } catch (error) {
      await install.close()
      throw error
    }
    if (spec.tier === 'L2') {
      void container
        .exec({ Cmd: ['/opt/node/bin/node', '-e', CDP_PROXY] })
        .then((handle) => handle.start({ Detach: true }))
        .catch(() => undefined)
    }
    // The daemon is not root, so a tree the container's own uid (or another
    // uid) created can be unreadable to the host shell. The container can
    // chmod what it owns; the daemon cannot.
    void container
      .exec({ Cmd: ['/bin/bash', '-c', 'umask 000; chmod -R a+rwX /home /task 2>/dev/null; true'] })
      .then((handle) => handle.start({ hijack: true, stdin: false }))
      .then((stream) => stream.resume())
      .catch(() => undefined)
    const info = await container.inspect()
    const host = info.NetworkSettings?.Networks?.[this.#cfg.network]?.IPAddress ?? ''
    const previewPort = spec.publishPreview ? 8080 : null
    const cdpPort = spec.tier === 'L2' ? 9223 : null
    return { id: info.Id, name, host, previewPort, cdpPort, install }
  }

  async inspect(id: string): Promise<{ running: boolean; paused: boolean; startedAt: number; cpu: number; memoryMb: number } | null> {
    try {
      const info = await this.#docker.getContainer(id).inspect()
      return {
        running: info.State.Running,
        paused: info.State.Paused,
        startedAt: Date.parse(info.State.StartedAt) || 0,
        cpu: (info.HostConfig.NanoCpus ?? 1_000_000_000) / 1e9,
        memoryMb: Math.round((info.HostConfig.Memory ?? GIB) / 1024 / 1024),
      }
    } catch {
      return null
    }
  }

  async pause(id: string): Promise<boolean> {
    try {
      await this.#docker.getContainer(id).pause()
      return true
    } catch (error) {
      console.error('pause failed', error)
      return false
    }
  }

  async unpause(id: string): Promise<boolean> {
    try {
      await this.#docker.getContainer(id).unpause()
      return true
    } catch {
      return false
    }
  }

  async resize(id: string, cpu: number, memoryMb: number): Promise<void> {
    await this.#docker.getContainer(id).update({
      NanoCpus: Math.round(cpu * 1e9),
      Memory: memoryMb * 1024 * 1024,
      MemorySwap: -1,
    })
  }

  async remove(id: string): Promise<void> {
    try {
      await this.#docker.getContainer(id).remove({ force: true })
    } catch {
      // Already gone.
    }
  }

  async stats(id: string): Promise<{ cpuPercent: number; memoryBytes: number; paused: boolean } | null> {
    try {
      const container = this.#docker.getContainer(id)
      const frame = async (): Promise<Record<string, any>> => {
        const stream = (await container.stats({ stream: true })) as NodeJS.ReadableStream & { destroy(): void }
        return await new Promise((resolve, reject) => {
          let buffer = ''
          let frames: Record<string, any>[] = []
          stream.on('data', (chunk: Buffer) => {
            buffer += chunk.toString()
            let index
            while ((index = buffer.indexOf('\n')) >= 0) {
              const line = buffer.slice(0, index)
              buffer = buffer.slice(index + 1)
              if (!line.trim()) continue
              frames.push(JSON.parse(line))
              if (frames.length >= 2) {
                stream.destroy()
                resolve(frames[1] as Record<string, any>)
                return
              }
            }
          })
          stream.on('error', reject)
          setTimeout(() => {
            stream.destroy()
            if (frames[0]) resolve(frames[0])
            else reject(new Error('stats timeout'))
          }, 3_000).unref()
        })
      }
      const raw = (await frame()) as {
        cpu_stats?: { cpu_usage?: { total_usage?: number }; system_cpu_usage?: number; online_cpus?: number }
        precpu_stats?: { cpu_usage?: { total_usage?: number }; system_cpu_usage?: number }
        memory_stats?: { usage?: number }
        pids_stats?: { current?: number }
        read?: string
      }
      const cpuDelta = (raw.cpu_stats?.cpu_usage?.total_usage ?? 0) - (raw.precpu_stats?.cpu_usage?.total_usage ?? 0)
      const systemDelta = (raw.cpu_stats?.system_cpu_usage ?? 0) - (raw.precpu_stats?.system_cpu_usage ?? 0)
      const cores = raw.cpu_stats?.online_cpus ?? 1
      const cpuPercent = systemDelta > 0 && cpuDelta > 0 ? (cpuDelta / systemDelta) * cores * 100 : 0
      return {
        cpuPercent: Math.round(cpuPercent * 10) / 10,
        memoryBytes: raw.memory_stats?.usage ?? 0,
        paused: false,
      }
    } catch {
      return null
    }
  }
}
