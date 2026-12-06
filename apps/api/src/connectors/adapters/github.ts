import type { IndexItem, InstallField, InstallSpec } from '../types.js'
import { hostOfUrl, item, type PullResult, type SourceAdapter, type SyncState } from './types.js'

const BASE = 'https://api.mcp.github.com/2025-09-15/v0/servers'
const PER_PAGE = 50

interface Input {
  name?: string
  description?: string
  is_secret?: boolean
  is_required?: boolean
  default?: string
  choices?: string[]
  value?: string
}

interface Package {
  identifier?: string
  runtime_hint?: string | null
  environment_variables?: Input[]
  package_arguments?: { type?: string; name?: string; value?: string; value_hint?: string }[]
}

interface Server {
  name?: string
  description?: string
  version?: string
  repository?: { url?: string; license?: string; readme?: string }
  remotes?: { transport_type?: string; url?: string; headers?: Input[] }[]
  packages?: Package[]
}

interface Reply {
  servers?: Server[]
  metadata?: { next_cursor?: string; page?: number }
}

function field(input: Input): InstallField | null {
  const key = input.name?.trim()
  if (!key) return null
  return {
    key,
    label: key,
    description: input.description,
    secret: input.is_secret === true,
    required: input.is_required === true,
    ...(input.default !== undefined ? { def: input.default } : {}),
    ...(input.choices?.length ? { choices: input.choices } : {}),
  }
}

function template(value: string): string {
  return value.replace(/\{(\w+)\}/g, (_, name: string) => `\${${name}}`)
}

function headerFields(list: Input[] | undefined): InstallField[] {
  return (list ?? []).flatMap((header) => {
    const names = [...(header.value ?? '').matchAll(/\{(\w+)\}/g)].map((match) => match[1] as string)
    if (names.length) return names.map((name) => field({ name, description: header.description, is_secret: header.is_secret, is_required: header.is_required }))
    const entry = field(header)
    return entry ? [entry] : []
  }).filter((entry): entry is InstallField => entry !== null)
}

export function resolveGithub(payload: Server): InstallSpec {
  const remote = payload.remotes?.find((entry) => entry.transport_type === 'streamable-http') ?? payload.remotes?.find((entry) => entry.transport_type === 'sse')
  if (remote?.url) {
    const headers = Object.fromEntries((remote.headers ?? []).filter((entry) => entry.name).map((entry) => [entry.name as string, template(entry.value ?? '')]))
    return {
      kind: 'mcp_remote',
      url: template(remote.url),
      headers,
      domains: hostOfUrl(remote.url),
      fields: headerFields(remote.headers),
      version: payload.version ?? null,
    }
  }

  const pkg = payload.packages?.find((entry) => ['npm', 'npx', 'uvx', 'uv', 'pypi'].includes(entry.runtime_hint ?? ''))
  if (pkg?.identifier && payload.version) {
    const runtime = pkg.runtime_hint === 'uvx' || pkg.runtime_hint === 'uv' || pkg.runtime_hint === 'pypi' ? 'pypi' : 'npm'
    return {
      kind: 'mcp_stdio',
      runtime,
      identifier: pkg.identifier,
      version: payload.version,
      args: (pkg.package_arguments ?? []).flatMap((entry) => {
        const value = entry.value !== undefined ? template(entry.value) : ''
        if (entry.type === 'named' && entry.name) return [`${entry.name}=${value}`]
        return value ? [value] : []
      }),
      env: Object.fromEntries((pkg.environment_variables ?? []).filter((entry) => entry.name).map((entry) => [entry.name as string, `\${${entry.name}}`])),
      domains: runtime === 'pypi' ? ['pypi.org', 'files.pythonhosted.org'] : ['registry.npmjs.org', 'registry.npmmirror.com'],
      fields: (pkg.environment_variables ?? []).map(field).filter((entry): entry is InstallField => entry !== null),
    }
  }

  if (payload.packages?.length) return { kind: 'unsupported', reason: '这个条目只有暂不支持的包类型', domains: [] }
  return { kind: 'unsupported', reason: '这个条目没有可用的远程地址或 npm/pypi 包', domains: [] }
}

export class GithubAdapter implements SourceAdapter {
  readonly id = 'mcp-github' as const
  readonly staleMs = 24 * 60 * 60_000

  constructor(private readonly http: { json<T>(url: string, signal: AbortSignal): Promise<T> }) {}

  async pull(state: SyncState, signal: AbortSignal): Promise<PullResult> {
    const page = Number(state.cursor ?? '1') || 1
    const reply = await this.http.json<Reply>(`${BASE}?per_page=${PER_PAGE}&page=${page}`, signal)
    const items: IndexItem[] = (reply.servers ?? []).flatMap((server) => {
      if (!server.name) return []
      const { readme: _readme, ...repository } = server.repository ?? {}
      return [
        item('mcp-github', server.name, {
          title: server.name.split('/').slice(-1)[0] ?? server.name,
          subtitle: server.name.split('/')[0] ?? '',
          description: server.description ?? '',
          publisher: server.name.split('/')[0] ?? '',
          license: server.repository?.license ?? '',
          repoUrl: server.repository?.url ?? '',
          version: server.version ?? null,
          payload: { ...server, repository },
        }),
      ]
    })
    const more = (reply.servers?.length ?? 0) === PER_PAGE
    return { items, next: more ? { cursor: String(page + 1) } : null }
  }

  resolve(entry: IndexItem): InstallSpec {
    return resolveGithub(entry.payload as Server)
  }
}
