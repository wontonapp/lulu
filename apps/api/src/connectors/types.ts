export type ConnectorKind = 'mcp_remote' | 'mcp_stdio' | 'skill' | 'email'
export type ConnectorSource = 'catalog' | 'url' | 'npm' | 'skill_git' | 'skill_zip' | 'builtin' | 'index'
export type ConnectorStatus = 'active' | 'update_available' | 'error' | 'disconnected'

/** Error categories with UI copy. */
export type ConnectorErrorCategory =
  | 'not_installed'
  | 'token_invalid'
  | 'egress_blocked'
  | 'connect_failed'
  | 'upstream_error'
  | 'disconnected'
  | 'oauth_expired'
  | 'scope_missing'

export interface ConnectorView {
  id: string
  kind: ConnectorKind
  source: ConnectorSource
  catalogId: string | null
  name: string
  ref: string
  version: string | null
  domains: string[]
  tools: ConnectorTool[]
  /** Off means installed but hidden from the Agent; builtin skills can only be off. */
  enabled: boolean
  status: ConnectorStatus
  error: { category: ConnectorErrorCategory; message: string } | null
  /** Last four characters of the first secret, never the value. */
  hint: string
  lastTestAt: number | null
  createdAt: number
}

export interface ConnectorTool {
  name: string
  title?: string
  description: string
  /** Skill only: installed directory and path base. */
  dir?: string
  base?: string
  /** MCP input schema, passed through to the model. */
  inputSchema?: unknown
  /** Standard MCP annotation; absence means unknown. */
  readOnlyHint?: boolean
  /** The user or a builtin marked it safe for unattended checks. */
  readOnly?: boolean
}

export interface ConnectorSecret {
  /** Field key → plain value. Empty for tokenless connectors. */
  values: Record<string, string>
}

/** One entry in a source's index; `payload` is the raw upstream record. */
export interface IndexItem {
  source: string
  ref: string
  title: string
  subtitle: string
  description: string
  publisher: string
  verified: boolean
  license: string
  repoUrl: string
  docsUrl: string
  iconUrl: string
  version: string | null
  payload: unknown
  deleted?: boolean
}

/** Auto-generated install form field. */
export interface InstallField {
  key: string
  label: string
  description?: string
  secret: boolean
  required: boolean
  def?: string
  choices?: string[]
}

export type InstallSpec =
  | { kind: 'mcp_remote'; url: string; headers: Record<string, string>; domains: string[]; fields: InstallField[]; version: string | null }
  | { kind: 'mcp_stdio'; runtime: 'npm' | 'pypi' | 'mcpb'; identifier: string; version: string; args: string[]; env: Record<string, string>; domains: string[]; fields: InstallField[]; digest?: string }
  | { kind: 'skill'; git: { url: string; commit: string; subpath?: string }; domains: string[]; fields: InstallField[]; version: string | null }
  | { kind: 'bundle'; items: InstallSpec[]; unsupported: string[]; domains: string[]; fields: InstallField[] }
  | { kind: 'unsupported'; reason: string; domains: string[] }

export class ConnectorError extends Error {
  readonly category: ConnectorErrorCategory
  readonly detail: string | undefined

  constructor(category: ConnectorErrorCategory, message: string, detail?: string) {
    super(message)
    this.category = category
    this.detail = detail
  }
}

const HTTP_CODES = new Map<number, ConnectorErrorCategory>([
  [401, 'token_invalid'],
  [403, 'token_invalid'],
  [407, 'egress_blocked'],
  [502, 'egress_blocked'],
  [503, 'upstream_error'],
  [504, 'upstream_error'],
])

export function classifyError(error: unknown): ConnectorErrorCategory {
  if (error instanceof ConnectorError) return error.category
  const message = error instanceof Error ? error.message : String(error)
  if (/401|unauthori[sz]ed|invalid.?token|token (?:expired|invalid)|AUTHENTICATIONFAILED/i.test(message)) return 'token_invalid'
  if (/ERR_(?:PROXY|TUNNEL)|proxy|blocked|407/i.test(message)) return 'egress_blocked'
  if (/ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up|timed out|timeout/i.test(message)) return 'connect_failed'
  if (/40[13]\b/.test(message)) return 'token_invalid'
  const shaped = error as { status?: number; statusCode?: number; code?: unknown } | undefined
  const rawCode = shaped?.status ?? shaped?.statusCode ?? shaped?.code
  const code = typeof rawCode === 'number' ? rawCode : Number(rawCode)
  if (code && HTTP_CODES.has(code)) return HTTP_CODES.get(code) as ConnectorErrorCategory
  if (code && code >= 400) return 'upstream_error'
  return 'connect_failed'
}

export const CONNECTOR_ERROR_COPY: Record<ConnectorErrorCategory, string> = {
  not_installed: '还没装好',
  token_invalid: '令牌无效或过期',
  egress_blocked: '出网被拦',
  connect_failed: '连不上',
  upstream_error: '对方报错',
  disconnected: '已断开',
  oauth_expired: '授权过期',
  scope_missing: '权限不够',
}
