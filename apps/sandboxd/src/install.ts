import { chmod, mkdir } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import path from 'node:path'

import type { SandboxdConfig } from './config.js'

export interface InstallEndpoint {
  url: string
  token: string
  close(): Promise<void>
}

export const PAUSED_REPLY = '装包功能暂停（安全修复中），镜像里预装的包照常 import'

const CACHE_DIRS = ['uv', 'pnpm', 'pnpm-cache', 'npm', 'config', 'envs'] as const

/**
 * P0 freeze: the broker accepts requests but runs nothing on the host. The
 * execution path is removed rather than flag-gated, so a missing setting can
 * never re-expose it. Cache dirs and mounts stay for the next design.
 */
export class InstallBroker {
  readonly #root: string
  readonly #token = 'paused'
  #server: Server | undefined

  constructor(cfg: SandboxdConfig) {
    this.#root = path.join(cfg.storageRoot, 'cache')
  }

  /** Creates the shared cache dirs before the container binds them. */
  async prepare(): Promise<void> {
    for (const name of CACHE_DIRS) {
      const dir = path.join(this.#root, name)
      await mkdir(dir, { recursive: true, mode: 0o777 })
      await chmod(dir, 0o777).catch(() => undefined)
    }
  }

  async start(gateway: string): Promise<InstallEndpoint> {
    await this.prepare()
    const server = createServer((request, response) => this.#handle(request, response))
    const listening = Promise.withResolvers<void>()
    server.once('error', listening.reject)
    server.listen(0, gateway, listening.resolve)
    await listening.promise
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    this.#server = server
    return {
      url: `http://${gateway}:${port}/run`,
      token: this.#token,
      close: async () => {
        this.#server = undefined
        const closed = Promise.withResolvers<void>()
        server.close(() => closed.resolve())
        server.closeAllConnections()
        await closed.promise
      },
    }
  }

  #handle(_request: IncomingMessage, response: ServerResponse): void {
    response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
    response.end(`${PAUSED_REPLY}\n@@EXIT@@ 1\n`)
  }
}
