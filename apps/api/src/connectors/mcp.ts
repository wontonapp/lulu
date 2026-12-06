import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ProxyAgent, type Dispatcher } from 'undici'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'

import type { ApiConfig } from '../config.js'
import { isPublicAddress } from '../webhook.js'
import { SandboxStdioTransport } from './stdio-transport.js'
import { ConnectorError, classifyError, type ConnectorKind, type ConnectorTool } from './types.js'

interface Live {
  client: Client
  transport: Transport
  tools: ConnectorTool[]
  host: string
  /** Container-bound for stdio servers: a new task means a new process. */
  taskId: string
  idle?: NodeJS.Timeout
}

export interface ConnectSpec {
  kind: ConnectorKind
  name: string
  ref: string
  env: Record<string, string>
  headers: Record<string, string>
  values: Record<string, string>
  projectId?: string | null
  /** Hosts this connection may reach; checked on every request and redirect. */
  authProvider?: OAuthClientProvider
  domains: string[]
}

function secretOf(values: Record<string, string>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = values[key]?.trim()
    if (value) return value
  }
  return undefined
}

/** Replaces every known secret in a result so tool output may be shown raw. */
export function maskSecrets(value: unknown, needles: string[]): unknown {
  const live = needles.map((needle) => needle.trim()).filter((needle) => needle.length >= 4)
  if (live.length === 0) return value
  const walk = (item: unknown): unknown => {
    if (typeof item === 'string') {
      let text = item
      for (const needle of live) text = text.split(needle).join(`••••${needle.slice(-4)}`)
      return text
    }
    if (Array.isArray(item)) return item.map(walk)
    if (item && typeof item === 'object') {
      return Object.fromEntries(Object.entries(item).map(([key, inner]) => [key, walk(inner)]))
    }
    return item
  }
  return walk(value)
}

/** Resolves template placeholders like `${app_secret}` in env/headers. */
export function fillValues(template: Record<string, string>, values: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, raw] of Object.entries(template)) {
    out[key] = raw.replace(/\$\{(\w+)\}/g, (_, name: string) => values[name] ?? '')
  }
  return out
}

/** `fetch` that refuses a host or redirect outside the declared domains. */
export interface GuardOptions {
  dispatcher?: Dispatcher
  /** Local tests need loopback; production reaches it through squid too. */
  allowPrivate?: boolean
  /** Injection point for tests; defaults to DNS. */
  resolve?: (host: string) => Promise<string[]>
}

export async function privateHost(host: string, resolve: GuardOptions['resolve']): Promise<boolean> {
  const bare = host.replace(/^\[|\]$/g, '')
  if (isIP(bare) !== 0) return !isPublicAddress(bare)
  let answers: string[]
  try {
    answers = resolve
      ? await resolve(bare)
      : (await lookup(bare, { all: true })).map((entry) => entry.address)
  } catch {
    throw new ConnectorError('connect_failed', `解析不了 ${host}`)
  }
  return answers.length === 0 || answers.some((address) => !isPublicAddress(address))
}

export function guardedFetch(domains: string[], options: GuardOptions = {}): typeof fetch {
  const allowed = new Set(domains.map((domain) => domain.toLowerCase().replace(/^\[|\]$/g, '')))
  return async (input, init) => {
    let url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    for (let hop = 0; hop < 6; hop += 1) {
      const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
      if (!allowed.has(host)) {
        throw new ConnectorError('egress_blocked', `远程跳到没声明的域名：${url.hostname}`)
      }
      if (!options.allowPrivate && await privateHost(host, options.resolve)) {
        throw new ConnectorError('egress_blocked', `目标是回环或内网地址：${url.hostname}`)
      }
      const direct = options.allowPrivate === true && (host === 'localhost' || isIP(host) === 4 && host.startsWith('127.'))
      const response = await fetch(url, { ...init, redirect: 'manual', ...(options.dispatcher && !direct ? { dispatcher: options.dispatcher } : {}) } as RequestInit)
      const location = response.headers.get('location')
      if (!location || ![301, 302, 303, 307, 308].includes(response.status)) return response
      url = new URL(location, url)
    }
    throw new ConnectorError('egress_blocked', '重定向次数太多')
  }
}

export class McpRuntime {
  readonly #config: ApiConfig
  readonly #pool = new Map<string, Live>()
  readonly #dispatcher: Dispatcher | undefined
  readonly #allowPrivate: boolean

  constructor(config: ApiConfig) {
    this.#config = config
    this.#dispatcher = config.pushProxy ? new ProxyAgent(config.pushProxy) : undefined
    this.#allowPrivate = config.connectorAllowPrivate
  }

  #key(userId: string, connectorId: string): string {
    return `${userId}:${connectorId}`
  }

  /** The sandbox user for stdio servers: distinct from the Agent's 10001. */
  get stdioUser(): number {
    return 10_002
  }

  async #remote(spec: ConnectSpec): Promise<{ client: Client; transport: Transport }> {
    const url = new URL(spec.ref)
    const headers = { ...spec.headers }
    const token = secretOf(spec.values, ['token', 'authCode', 'app_secret', 'secret'])
    if (token && !headers.authorization && !headers.Authorization) headers.authorization = `Bearer ${token}`
    const fetchImpl = guardedFetch(spec.domains, { dispatcher: this.#dispatcher, allowPrivate: this.#allowPrivate })
    const streamable = new StreamableHTTPClientTransport(url, {
      requestInit: { headers },
      fetch: fetchImpl,
      ...(spec.authProvider ? { authProvider: spec.authProvider } : {}),
    })
    const client = new Client({ name: 'zing-connectors', version: '1' })
    try {
      await client.connect(streamable)
      return { client, transport: streamable }
    } catch (error) {
      if (error instanceof UnauthorizedError) throw error
      // Old servers only speak SSE; retry once before giving up.
      const sse = new SSEClientTransport(url, {
        requestInit: { headers },
        ...(spec.authProvider ? { authProvider: spec.authProvider } : {}),
        eventSourceInit: {
          fetch: (input: string | URL, init?: RequestInit) => fetchImpl(input, { ...init, headers: { ...headers, accept: 'text/event-stream' } }),
        },
      })
      const retry = new Client({ name: 'zing-connectors', version: '1' })
      try {
        await retry.connect(sse)
        return { client: retry, transport: sse }
      } catch {
        throw error
      }
    }
  }

  async #connect(userId: string, connectorId: string, taskId: string, spec: ConnectSpec, onHost?: (host: string) => Promise<void>): Promise<Live> {
    const key = this.#key(userId, connectorId)
    const existing = this.#pool.get(key)
    if (existing && (spec.kind !== 'mcp_stdio' || existing.taskId === taskId)) return this.#touch(existing, userId, connectorId)
    // A stdio server lives in one task's container; a cached process from
    // another (destroyed) container can never answer again.
    if (existing) await this.close(userId, connectorId).catch(() => undefined)
    if (spec.kind === 'skill' || spec.kind === 'email') throw new Error(`${spec.kind} has no MCP transport`)

    let client: Client
    let transport: Transport
    let host = ''
    let live: Live | undefined
    const drop = (): void => {
      if (!live || this.#pool.get(key) !== live) return
      this.#pool.delete(key)
      if (live.idle) clearTimeout(live.idle)
    }
    if (spec.kind === 'mcp_stdio') {
      const sandbox = new SandboxStdioTransport(this.#config.execUrl, this.#config.execToken, {
        taskId,
        userId,
        command: spec.ref,
        cwd: '/home',
        env: {
          ...spec.env,
          HOME: '/home',
          PATH: '/opt/sandbox/bin:/opt/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
          npm_config_cache: '/tmp/npm-cache',
          NODE_OPTIONS: '--import=/home/.tools/proxy.mjs',
          NO_PROXY: '127.0.0.1,localhost',
          no_proxy: '127.0.0.1,localhost',
          http_proxy: this.#config.connectorProxy,
          https_proxy: this.#config.connectorProxy,
          HTTP_PROXY: this.#config.connectorProxy,
          HTTPS_PROXY: this.#config.connectorProxy,
        },
        user: this.stdioUser,
        ...(spec.projectId ? { projectId: spec.projectId } : {}),
      })
      sandbox.onclose = drop
      host = await sandbox.prepare()
      if (host) await onHost?.(host)
      client = new Client({ name: 'zing-connectors', version: '1' })
      try {
        await client.connect(sandbox)
      } catch (error) {
        await sandbox.close().catch(() => undefined)
        throw error
      }
      transport = sandbox
    } else {
      const remote = await this.#remote(spec)
      const previous = remote.transport.onclose
      remote.transport.onclose = () => {
        previous?.()
        drop()
      }
      client = remote.client
      transport = remote.transport
    }

    try {
      const listed = await client.listTools()
      const tools: ConnectorTool[] = listed.tools.map((tool) => ({
        name: tool.name,
        description: tool.description ?? '',
        ...(tool.title ? { title: tool.title } : {}),
        ...(tool.inputSchema ? { inputSchema: tool.inputSchema } : {}),
        ...(tool.annotations?.readOnlyHint === true ? { readOnlyHint: true } : {}),
      }))
      live = { client, transport, tools, host, taskId }
    } catch (error) {
      await transport.close().catch(() => undefined)
      throw error
    }
    this.#pool.set(key, live)
    return this.#touch(live, userId, connectorId)
  }

  #touch(live: Live, userId: string, connectorId: string): Live {
    if (live.idle) clearTimeout(live.idle)
    live.idle = setTimeout(() => {
      void this.close(userId, connectorId)
    }, this.#config.connectorIdleMs)
    live.idle.unref()
    return live
  }

  async tools(userId: string, connectorId: string, taskId: string, spec: ConnectSpec, onHost?: (host: string) => Promise<void>): Promise<ConnectorTool[]> {
    const live = await this.#connect(userId, connectorId, taskId, spec, onHost)
    return live.tools
  }

  /** Live list without reconnecting; undefined when not connected. */
  cached(userId: string, connectorId: string): ConnectorTool[] | undefined {
    return this.#pool.get(this.#key(userId, connectorId))?.tools
  }

  host(userId: string, connectorId: string): string {
    return this.#pool.get(this.#key(userId, connectorId))?.host ?? ''
  }

  async call(
    userId: string,
    connectorId: string,
    taskId: string,
    spec: ConnectSpec,
    tool: string,
    args: Record<string, unknown>,
    onHost?: (host: string) => Promise<void>,
  ): Promise<unknown> {
    const live = await this.#connect(userId, connectorId, taskId, spec, onHost)
    this.#touch(live, userId, connectorId)
    try {
      const result = await live.client.callTool({ name: tool, arguments: args }, undefined, { timeout: 120_000 })
      return maskSecrets(result, Object.values(spec.values))
    } catch (error) {
      // The container may be gone mid-call; retrying on a dead transport only burns the timeout.
      if (spec.kind === 'mcp_stdio') await this.close(userId, connectorId).catch(() => undefined)
      throw new ConnectorError(classifyError(error), error instanceof Error ? error.message : String(error))
    }
  }

  async close(userId: string, connectorId: string): Promise<void> {
    const key = this.#key(userId, connectorId)
    const live = this.#pool.get(key)
    if (!live) return
    this.#pool.delete(key)
    if (live.idle) clearTimeout(live.idle)
    await live.transport.close().catch(() => undefined)
  }

  /** The task's container is being destroyed; its stdio servers went with it. */
  async releaseTask(taskId: string): Promise<void> {
    const keys = [...this.#pool.entries()].filter(([, live]) => live.taskId === taskId).map(([key]) => key)
    for (const key of keys) {
      const live = this.#pool.get(key)
      if (!live || live.taskId !== taskId) continue
      this.#pool.delete(key)
      if (live.idle) clearTimeout(live.idle)
      await live.transport.close().catch(() => undefined)
    }
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.#pool.keys()].map(async (key) => {
      const [userId, connectorId] = key.split(':') as [string, string]
      await this.close(userId, connectorId)
    }))
    await this.#dispatcher?.close()
  }
}
