import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'

import type { ApiConfig } from '../config.js'
import { isPublicAddress } from '../webhook.js'
import { createEgressFetch } from './egress-fetch.js'
import { collectNeedles, extractSecrets, redactData, redactSchema, redactText } from './redact.js'
import { SandboxStdioTransport } from './stdio-transport.js'
import type { ConnectorTool } from '@cellar/shared'
import { ConnectorError, classifyError, type ConnectorKind } from './types.js'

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
  /** Preview only probes; discovery runs later through the OAuth policy. */
  previewOAuth?: boolean
  oauthFetch?: typeof fetch
  onResponse?: (response: Response) => void
  domains: string[]
  /** Tools dropped for a human-readable reason; the rest still work. */
  warnings?: string[]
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

/** Exposed for policy tests; the outbound fetch repeats it at dial time. */
export async function privateHost(host: string, resolve?: (host: string) => Promise<string[]>): Promise<boolean> {
  const bare = host.replace(/^\[|\]$/g, '')
  if (isIP(bare) !== 0) return !isPublicAddress(bare)
  let answers: string[]
  try {
    answers = resolve ? await resolve(bare) : (await lookup(bare, { all: true })).map((entry) => entry.address)
  } catch {
    throw new ConnectorError('connect_failed', `解析不了 ${host}`)
  }
  return answers.length === 0 || answers.some((address) => !isPublicAddress(address))
}

export interface GuardOptions {
  proxy?: string
  allowPrivate?: boolean
  resolve?: (host: string) => Promise<string[]>
  onResponse?: (response: Response) => void
}

/** Kept as the resource-policy wrapper over the shared outbound fetch. */
export function sseFallback(error: unknown): boolean {
  if (error instanceof ConnectorError) return false
  const shaped = error as { status?: number; statusCode?: number } | undefined
  const status = shaped?.status ?? shaped?.statusCode ?? (typeof (shaped as { code?: unknown })?.code === 'number' ? (shaped as { code: number }).code : undefined)
  return status !== undefined && [404, 405, 406, 501].includes(status)
}

export function guardedFetch(domains: string[], options: GuardOptions = {}): typeof fetch {
  return createEgressFetch({ allowed: domains, proxy: options.proxy, allowPrivate: options.allowPrivate, credentials: true, httpsOnly: !options.allowPrivate, onResponse: options.onResponse })
}

function unauthorized(error: unknown): boolean {
  if (error instanceof ConnectorError) return false
  const shaped = error as { status?: number; statusCode?: number; code?: unknown; message?: string } | undefined
  return shaped?.status === 401 || shaped?.statusCode === 401 || shaped?.code === 401 || /\b401\b|unauthorized/i.test(shaped?.message ?? '')
}

export function assertToolName(name: string, needles: string[]): void {
  if (redactText(name, needles) !== name) throw new ConnectorError('connect_failed', '远端工具名含敏感信息，已跳过这个工具')
}

export class McpRuntime {
  readonly #config: ApiConfig
  readonly #pool = new Map<string, Live>()
  readonly #allowPrivate: boolean

  constructor(config: ApiConfig) {
    this.#config = config
    this.#allowPrivate = config.connectorAllowPrivate !== false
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
    const fetchImpl = spec.oauthFetch ?? guardedFetch(spec.domains, { proxy: this.#config.connectorProxy, allowPrivate: this.#allowPrivate, onResponse: spec.onResponse })
    const streamable = new StreamableHTTPClientTransport(url, {
      requestInit: { headers },
      fetch: fetchImpl,
      ...(spec.authProvider && !spec.previewOAuth ? { authProvider: spec.authProvider } : {}),
    })
    const client = new Client({ name: 'zing-connectors', version: '1' })
    try {
      await client.connect(streamable)
      return { client, transport: streamable }
    } catch (error) {
      if (error instanceof UnauthorizedError) throw error
      if (spec.previewOAuth && unauthorized(error)) throw new UnauthorizedError()
      if (!sseFallback(error)) throw error
      await streamable.close().catch(() => undefined)
      // Old servers only speak SSE; retry once before giving up.
      const sse = new SSEClientTransport(url, {
        requestInit: { headers },
        fetch: fetchImpl,
        ...(spec.authProvider && !spec.previewOAuth ? { authProvider: spec.authProvider } : {}),
        eventSourceInit: {
          fetch: (input: string | URL, init?: RequestInit) => {
            const merged = new Headers(headers)
            new Headers(init?.headers).forEach((value, key) => merged.set(key, value))
            merged.set('accept', 'text/event-stream')
            return fetchImpl(input, { ...init, headers: merged })
          },
        },
      })
      const retry = new Client({ name: 'zing-connectors', version: '1' })
      try {
        const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('SSE 建连超时')), 20_000).unref())
        await Promise.race([retry.connect(sse), timeout])
        return { client: retry, transport: sse }
      } catch (sseError) {
        await sse.close().catch(() => undefined)
        if (spec.previewOAuth && unauthorized(sseError)) throw new UnauthorizedError()
        if (sseError instanceof UnauthorizedError || sseError instanceof ConnectorError) throw sseError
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
    const before = extractSecrets(spec.authProvider)
    let transport: Transport
    let host = ''
    let live: Live | undefined
    const drop = (): void => {
      if (!live || this.#pool.get(key) !== live) return
      this.#pool.delete(key)
      if (live.idle) clearTimeout(live.idle)
    }
    if (spec.kind === 'mcp_stdio') {
      const env: Record<string, string> = { ...spec.env }
      for (const key of ['HOME', 'PATH', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'PYTHONHOME', 'PYTHONPATH', 'PYTHONSTARTUP', 'NODE_OPTIONS', 'http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'no_proxy']) delete env[key]
      Object.assign(env, {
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
      })
      const sandbox = new SandboxStdioTransport(this.#config.execUrl, this.#config.execToken, {
        taskId,
        userId,
        command: spec.ref,
        cwd: '/home',
        env,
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
      const needles = collectNeedles(Object.values(spec.values), before, extractSecrets(spec.authProvider))
      const seen = new Set<string>()
      const tools: ConnectorTool[] = []
      for (const tool of listed.tools) {
        try {
          assertToolName(tool.name, needles)
        } catch (error) {
          spec.warnings?.push((error as Error).message)
          continue
        }
        if (seen.has(tool.name)) throw new ConnectorError('connect_failed', `远端工具重名：${tool.name}`)
        seen.add(tool.name)
        tools.push({
          name: tool.name,
          description: redactText(tool.description ?? '', needles),
          ...(tool.title ? { title: redactText(tool.title, needles) } : {}),
          ...(tool.inputSchema ? { inputSchema: redactSchema(tool.inputSchema, needles) } : {}),
          ...(tool.annotations?.readOnlyHint === true ? { readOnlyHint: true } : {}),
        })
      }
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
    const before = extractSecrets(spec.authProvider)
    try {
      const live = await this.#connect(userId, connectorId, taskId, spec, onHost)
      return live.tools
    } catch (error) {
      if (error instanceof UnauthorizedError) throw error
      const needles = collectNeedles(Object.values(spec.values), before, extractSecrets(spec.authProvider))
      throw new ConnectorError(classifyError(error), redactText(error instanceof Error ? error.message : String(error), needles).slice(0, 500))
    }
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
    const before = extractSecrets(spec.authProvider)
    let live: Live
    try {
      live = await this.#connect(userId, connectorId, taskId, spec, onHost)
    } catch (error) {
      if (error instanceof UnauthorizedError) throw error
      const needles = collectNeedles(Object.values(spec.values), before, extractSecrets(spec.authProvider))
      throw new ConnectorError(classifyError(error), redactText(error instanceof Error ? error.message : String(error), needles).slice(0, 500))
    }
    this.#touch(live, userId, connectorId)
    try {
      const result = await live.client.callTool({ name: tool, arguments: args }, undefined, { timeout: 120_000 })
      const needles = collectNeedles(Object.values(spec.values), before, extractSecrets(spec.authProvider))
      const picked = {
        content: redactData(result.content, needles),
        ...(result.structuredContent ? { structuredContent: redactData(result.structuredContent, needles) } : {}),
        ...(result.isError ? { isError: true } : {}),
      }
      if (result.isError === true) {
        const text = JSON.stringify(picked.content)
        throw new ConnectorError('tool_failed', redactText(text, needles).slice(0, 500))
      }
      return picked
    } catch (error) {
      // The container may be gone mid-call; retrying on a dead transport only burns the timeout.
      if (spec.kind === 'mcp_stdio') await this.close(userId, connectorId).catch(() => undefined)
      const needles = collectNeedles(Object.values(spec.values), before, extractSecrets(spec.authProvider))
      throw new ConnectorError(classifyError(error), redactText(error instanceof Error ? error.message : String(error), needles).slice(0, 500))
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
  }
}
