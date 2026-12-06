import type { IndexItem, InstallField, InstallSpec } from '../types.js'
import { hostOfUrl, item, type PullResult, type SourceAdapter, type SyncState } from './types.js'

const BASE = 'https://registry.modelcontextprotocol.io/v0.1/servers'
const LIMIT = 100

interface Input {
  name?: string
  description?: string
  isSecret?: boolean
  isRequired?: boolean
  default?: string
  choices?: string[]
  value?: string
}

interface Remote {
  type?: string
  url?: string
  headers?: Input[]
  variables?: Record<string, Input>
}

interface Arg {
  type?: string
  name?: string
  value?: string
  valueHint?: string
}

interface Package {
  registryType?: string
  identifier?: string
  version?: string
  transport?: { type?: string; url?: string }
  fileSha256?: string
  environmentVariables?: Input[]
  packageArguments?: Arg[]
  runtimeArguments?: Arg[]
}

interface Server {
  name?: string
  title?: string
  description?: string
  version?: string
  websiteUrl?: string
  repository?: { url?: string }
  icons?: { src?: string }[]
  remotes?: Remote[]
  packages?: Package[]
}

function fields(list: Input[] | undefined, variables: Record<string, Input> | undefined): InstallField[] {
  const named = Object.entries(variables ?? {}).map(([name, input]) => ({ ...input, name }))
  return [...(list ?? []), ...named].map(field).filter((entry): entry is InstallField => entry !== null)
}

interface Reply {
  servers?: { server?: Server; _meta?: { 'io.modelcontextprotocol.registry/official'?: { status?: string } } }[]
  metadata?: { nextCursor?: string }
}

function field(input: Input): InstallField | null {
  const key = input.name?.trim()
  if (!key) return null
  return {
    key,
    label: key,
    description: input.description,
    secret: input.isSecret === true,
    required: input.isRequired === true,
    ...(input.default !== undefined ? { def: input.default } : {}),
    ...(input.choices?.length ? { choices: input.choices } : {}),
  }
}


/** server.json templates use `{name}`; the installer uses `${name}`. */
function template(value: string): string {
  return value.replace(/\{(\w+)\}/g, (_, name: string) => `\${${name}}`)
}

function args(list: Arg[] | undefined): string[] {
  const out: string[] = []
  for (const entry of list ?? []) {
    const value = entry.value !== undefined ? template(entry.value) : ''
    if (entry.type === 'named' && entry.name) out.push(`${entry.name}=${value}`)
    else if (value) out.push(value)
  }
  return out
}

/** A header value like `Bearer {token}` asks for `token`, not the header name. */
function headerFields(list: Input[] | undefined): InstallField[] {
  return (list ?? []).flatMap((header) => {
    const names = [...(header.value ?? '').matchAll(/\{(\w+)\}/g)].map((match) => match[1] as string)
    if (names.length) {
      return names.map((name) => field({ name, description: header.description, isSecret: header.isSecret, isRequired: header.isRequired }))
    }
    const entry = field(header)
    return entry ? [entry] : []
  }).filter((entry): entry is InstallField => entry !== null)
}

export function resolveOfficial(payload: Server): InstallSpec {
  const remotes = payload.remotes ?? []
  const remote = remotes.find((entry) => entry.type === 'streamable-http') ?? remotes.find((entry) => entry.type === 'sse')
  if (remote?.url) {
    const headers = Object.fromEntries((remote.headers ?? []).filter((entry) => entry.name).map((entry) => [entry.name as string, template(entry.value ?? '')]))
    return {
      kind: 'mcp_remote',
      url: template(remote.url),
      headers,
      domains: hostOfUrl(remote.url),
      fields: [...headerFields(remote.headers), ...fields(undefined, remote.variables)],
      version: payload.version ?? null,
    }
  }

  const packages = payload.packages ?? []
  const pkg = packages.find((entry) => (entry.transport?.type ?? 'stdio') === 'stdio' && ['npm', 'pypi'].includes(entry.registryType ?? ''))
  const mcpb = packages.find((entry) => entry.registryType === 'mcpb' && entry.identifier && entry.fileSha256)
  if (mcpb?.identifier && mcpb.fileSha256) {
    return {
      kind: 'mcp_stdio',
      runtime: 'mcpb',
      identifier: mcpb.identifier,
      version: mcpb.version ?? payload.version ?? '1',
      args: args(mcpb.packageArguments),
      env: Object.fromEntries((mcpb.environmentVariables ?? []).filter((entry) => entry.name).map((entry) => [entry.name as string, `\${${entry.name}}`])),
      domains: hostOfUrl(mcpb.identifier),
      fields: fields(mcpb.environmentVariables, undefined),
      digest: mcpb.fileSha256,
    }
  }
  if (pkg?.identifier && pkg.version && (pkg.registryType === 'npm' || pkg.registryType === 'pypi')) {
    return {
      kind: 'mcp_stdio',
      runtime: pkg.registryType === 'pypi' ? 'pypi' : 'npm',
      identifier: pkg.identifier,
      version: pkg.version,
      args: args(pkg.packageArguments),
      env: Object.fromEntries((pkg.environmentVariables ?? []).filter((entry) => entry.name).map((entry) => [entry.name as string, `\${${entry.name}}`])),
      domains: pkg.registryType === 'pypi' ? ['pypi.org', 'pypi.tuna.tsinghua.edu.cn', 'files.pythonhosted.org'] : ['registry.npmjs.org', 'registry.npmmirror.com'],
      fields: fields(pkg.environmentVariables, undefined),
    }
  }

  if (packages.some((entry) => entry.registryType === 'oci')) {
    return { kind: 'unsupported', reason: 'OCI 镜像暂不支持', domains: [] }
  }
  return { kind: 'unsupported', reason: '这个条目没有可用的远程地址或 npm/pypi 包', domains: [] }
}

export class OfficialAdapter implements SourceAdapter {
  readonly id = 'mcp-official' as const
  readonly staleMs = 60 * 60_000

  constructor(private readonly http: { json<T>(url: string, signal: AbortSignal): Promise<T> }) {}

  async pull(state: SyncState, signal: AbortSignal): Promise<PullResult> {
    const query = new URLSearchParams({ limit: String(LIMIT), version: 'latest' })
    if (state.since) query.set('updated_since', new Date(state.since).toISOString())
    if (state.cursor) query.set('cursor', state.cursor)
    const reply = await this.http.json<Reply>(`${BASE}?${query.toString()}`, signal)
    const items = this.#items(reply)
    const next = reply.metadata?.nextCursor
    return { items, next: next ? { cursor: next, since: state.since } : null }
  }

  async search(query: string, signal: AbortSignal): Promise<IndexItem[]> {
    const params = new URLSearchParams({ limit: '20', version: 'latest', search: query })
    const reply = await this.http.json<Reply>(`${BASE}?${params.toString()}`, signal)
    return this.#items(reply)
  }

  #items(reply: Reply): IndexItem[] {
    const items: IndexItem[] = []
    for (const row of reply.servers ?? []) {
      const server = row.server
      if (!server?.name) continue
      if (row._meta?.['io.modelcontextprotocol.registry/official']?.status === 'deleted') {
        items.push(item('mcp-official', server.name, { title: server.name, payload: server, deleted: true }))
        continue
      }
      items.push(
        item('mcp-official', server.name, {
          title: server.title?.trim() || server.name,
          subtitle: server.name.split('/')[0] ?? '',
          description: server.description ?? '',
          publisher: server.name.split('/')[0] ?? '',
          repoUrl: server.repository?.url ?? '',
          docsUrl: server.websiteUrl ?? '',
          iconUrl: server.icons?.[0]?.src ?? '',
          version: server.version ?? null,
          payload: server,
        }),
      )
    }
    return items
  }

  resolve(entry: IndexItem): InstallSpec {
    return resolveOfficial(entry.payload as Server)
  }
}
