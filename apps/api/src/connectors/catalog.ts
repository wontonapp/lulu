import type { ConnectorKind, ConnectorSource, InstallSpec } from './types.js'

export interface CatalogField {
  key: string
  label: string
  placeholder?: string
  /** Encrypted value the user fills. */
  secret?: boolean
  /** Fixed non-secret value. */
  value?: string
  hint?: string
  optional?: boolean
}

export interface CatalogEntry {
  id: string
  title: string
  subtitle: string
  description: string
  docsUrl: string
  license: string
  kind: ConnectorKind
  source: ConnectorSource
  /** Where it runs, in one sentence for the disclosure page. */
  runtime: string
  /** What the token grants. */
  permission: string
  domains: string[]
  fields: CatalogField[]
  mcp?: {
    /** npm package and exact version installed under the user's home. */
    package?: string
    version?: string
    /** npm or pypi; npm when omitted. */
    pkgRuntime?: 'npm' | 'pypi' | 'mcpb'
    /** Shell command with ${field} placeholders. */
    command?: string
    /** Package arguments appended to the command. */
    args?: string[]
    /** MCPB artifact hash. */
    digest?: string
    url?: string
    env?: Record<string, string>
    headers?: Record<string, string>
  }
  skills?: { url: string; commit?: string; subpath?: string }
  /** Plugin bundle children, previewed as one card. */
  bundle?: InstallSpec[]
  bundleUnsupported?: string[]
  /** Extra npm CLI installed next to the skills. */
  tools?: { package: string; version: string; bin: string }[]
  /** How the token gets into the tool. */
  auth?: 'env' | 'args' | 'pty'
}

/**
 * The curated directory. Everything the disclosure page needs is declared
 * here; a preview only fills the live tool list and the locked version.
 */
export const CATALOG: CatalogEntry[] = [
  {
    id: 'feishu',
    title: '飞书',
    subtitle: '文档、表格、消息',
    description: '让噜噜在你的飞书里找文档、读表格、发消息。读写的范围由你给应用开通的权限决定。',
    docsUrl: 'https://github.com/larksuite/lark-openapi-mcp',
    license: 'MIT',
    kind: 'mcp_stdio',
    source: 'catalog',
    runtime: '在服务器的沙箱里运行（单独用户，令牌只给这个进程）',
    permission: '你自建应用的 App ID 和 App Secret；以应用身份调用你开通的权限',
    domains: ['open.feishu.cn', 'open.larksuite.com', 'registry.npmjs.org', 'registry.npmmirror.com'],
    fields: [
      { key: 'app_id', label: 'App ID', placeholder: 'cli_…' },
      { key: 'app_secret', label: 'App Secret', secret: true },
    ],
    mcp: {
      package: '@larksuiteoapi/lark-mcp',
      version: '0.5.1',
      command: 'node "{dir}/node_modules/@larksuiteoapi/lark-mcp/dist/cli.js" mcp -a "$app_id" -s "$app_secret"',
    },
    auth: 'env',
  },
  {
    id: 'dingtalk',
    title: '钉钉',
    subtitle: '通讯录、待办、日程',
    description: '让噜噜查通讯录、建待办、约日程、发工作通知，用的是企业内部应用的凭据。',
    docsUrl: 'https://github.com/open-dingtalk/dingtalk-mcp',
    license: 'MIT',
    kind: 'mcp_stdio',
    source: 'catalog',
    runtime: '在服务器的沙箱里运行（单独用户，令牌只给这个进程）',
    permission: '企业内部应用的 Client ID 和 Client Secret；以应用身份调用，权限点跟你的开通一致',
    domains: ['oapi.dingtalk.com', 'api.dingtalk.com', 'registry.npmjs.org', 'registry.npmmirror.com'],
    fields: [
      { key: 'client_id', label: 'Client ID', placeholder: '应用详情-凭证与基础信息' },
      { key: 'client_secret', label: 'Client Secret', secret: true },
    ],
    mcp: {
      package: 'dingtalk-mcp',
      version: '1.1.21',
      command: 'node "{dir}/node_modules/dingtalk-mcp/dist/cli.js"',
      env: { DINGTALK_Client_ID: '${client_id}', DINGTALK_Client_Secret: '${client_secret}', ACTIVE_PROFILES: 'ALL' },
    },
    auth: 'env',
  },
  {
    id: 'wecom',
    title: '企业微信',
    subtitle: '消息、文档、邮件、日程',
    description: '用企业微信官方命令行，让噜噜发消息、读写文档、查邮件、排日程。装时写一次机器人凭据，之后由官方 CLI 保管。',
    docsUrl: 'https://github.com/WecomTeam/wecom-cli',
    license: 'MIT',
    kind: 'skill',
    source: 'catalog',
    runtime: '官方 CLI 和技能脚本跑在沙箱里，凭据由 CLI 自己加密存在你的目录',
    permission: '智能机器人 Bot ID 和 Secret；能读写你授予的文档、日程、消息、邮件',
    domains: ['qyapi.weixin.qq.com', 'wwcdn.weixin.qq.com', 'registry.npmjs.org', 'registry.npmmirror.com'],
    fields: [
      { key: 'bot_id', label: 'Bot ID', placeholder: '智能机器人详情页' },
      { key: 'bot_secret', label: 'Secret', secret: true },
    ],
    skills: { url: 'https://github.com/WecomTeam/wecom-cli', commit: '078e7e10c2c815734892d60b915f155d39e6687b', subpath: 'skills' },
    tools: [{ package: '@wecom/cli', version: '1.3.4', bin: 'wecom-cli' }],
    auth: 'pty',
  },
  {
    id: 'baidu-netdisk',
    title: '百度网盘',
    subtitle: '网盘文件',
    description: '查网盘容量、找文件、分享和转存。百度官方的连接服务，用你自己的授权令牌，令牌 30 天有效。',
    docsUrl: 'https://pan.baidu.com/union/doc/mcp-server/%E6%93%8D%E4%BD%9C%E6%8C%87%E5%8D%97/%E5%9C%A8-agent-%E4%B8%AD%E8%87%AA%E5%AE%9A%E4%B9%89%E4%BD%BF%E7%94%A8/',
    license: '官方服务，客户端许可证未核实',
    kind: 'mcp_remote',
    source: 'catalog',
    runtime: '由服务器的 API 代连百度官方 MCP（mcp-pan.baidu.com）',
    permission: '你的百度网盘 Access Token；能读写你网盘里的文件',
    domains: ['mcp-pan.baidu.com', 'openapi.baidu.com', 'pan.baidu.com'],
    fields: [
      { key: 'token', label: 'Access Token', secret: true, placeholder: '授权回调地址里的 access_token' },
    ],
    mcp: {
      url: 'https://mcp-pan.baidu.com/sse',
      headers: { Authorization: 'Bearer ${token}' },
    },
    auth: 'args',
  },
  {
    id: 'email',
    title: '邮箱',
    subtitle: 'IMAP / SMTP',
    description: '让噜噜读你的收件箱、按关键词找邮件、替你发信。填邮箱服务商给的 IMAP/SMTP 地址和授权码。',
    docsUrl: 'https://datatracker.ietf.org/doc/html/rfc9051',
    license: '内置连接器',
    kind: 'email',
    source: 'builtin',
    runtime: '由服务器的 API 直接连你的邮箱服务器',
    permission: '整个邮箱的读写权限；授权码等同密码，只加密存在服务器上',
    domains: [],
    fields: [
      { key: 'email', label: '邮箱地址', placeholder: 'you@example.com' },
      { key: 'username', label: '登录名', placeholder: '通常和邮箱地址相同', optional: true },
      { key: 'authCode', label: '授权码', secret: true, hint: '服务商设置里生成的专用密码，不是登录密码' },
      { key: 'imapHost', label: 'IMAP 服务器', placeholder: 'imap.example.com' },
      { key: 'imapPort', label: 'IMAP 端口', value: '993' },
      { key: 'smtpHost', label: 'SMTP 服务器', placeholder: 'smtp.example.com' },
      { key: 'smtpPort', label: 'SMTP 端口', value: '465' },
      { key: 'secure', label: '用 TLS', value: '1', hint: '993/465 填 1；143/25 的 STARTTLS 暂不支持' },
    ],
  },
]

export function catalogEntry(id: string): CatalogEntry | undefined {
  return CATALOG.find((entry) => entry.id === id)
}

export function catalogView(): Omit<CatalogEntry, 'mcp' | 'skills' | 'tools'>[] {
  return CATALOG.map(({ mcp: _mcp, skills: _skills, tools: _tools, ...rest }) => rest)
}
