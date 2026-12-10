import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { chmod, cp, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { DueTimer } from '../due-timer.js'
import type { ApiConfig } from '../config.js'
import { auth, UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js'
import { PathEscapeError, resolveRealWithin, type Paths } from '../paths.js'
import { emailPreset, type ConnectorTool, type PreviewView, type RecommendItem } from '@cellar/shared'
import { HELP_SKILL, readHelp } from './builtin.js'
import { safeExtractZip } from './safe-zip.js'
import { CATALOG, catalogEntry, type CatalogEntry, type CatalogField } from './catalog.js'
import { createEgressFetch, CATALOG_HOSTS } from './egress-fetch.js'
import { collectNeedles, extractSecrets, redactText } from './redact.js'
import { ImapClient, sendMail, type MailAccount } from './email.js'
import { ConnectorEgress, normalizeDomains } from './egress.js'
import { fillValues, McpRuntime } from './mcp.js'
import { localize, remember } from '../connect/describe.js'
import { stageMcpb } from './mcpb.js'
import { ConnectorIndex } from './index.js'
import { ConnectorSearch } from './discover.js'
import { cloneAt, copySkill, isSkillSource, measureTree, parseSkillSource, readSkills, realWithin, remoteHead, skillLicense, skillTools, type SkillSource } from './skills.js'
import { constraintsFor } from './runtime-constraints.js'
import { SkillCatalog, type SkillCatalogRow } from '../skills/catalog.js'
import { cleanLine, hasChinese } from '../skills/text.js'

import { OAuthProvider, OAuthStore } from './oauth.js'
import { ConnectorStore, hintFor, toolsHash } from './store.js'
import {
  classifyError,
  ConnectorError,
  type ConnectorErrorCategory,
  type ConnectorKind,
  type ConnectorSource,
  type ConnectorView,
  type IndexItem,
  type InstallField,
  type InstallSpec,
} from './types.js'

export interface PreviewInput {
  catalogId?: string
  url?: string
  npm?: string
  git?: string
  commit?: string
  source?: string
  ref?: string
  fields?: Record<string, string>
  token?: string
  /** Preview whose OAuth flow just completed. */
  oauthId?: string
}

interface PreviewRecord {
  id: string
  userId: string
  createdAt: number
  taskId: string
  kind: ConnectorKind
  source: ConnectorSource
  catalogId: string | null
  name: string
  ref: string
  version: string | null
  contentHash: string | null
  domains: string[]
  env: Record<string, string>
  headers: Record<string, string>
  args: string[]
  secretKeys: string[]
  values: Record<string, string>
  tools: ConnectorTool[]
  host: string
  installDir: string | null
  hintSource: string
  license: string
  indexSource?: string
  indexRef?: string
  oauth?: boolean
  warnings?: string[]
  oauthId?: string
  resourceMetadataUrl?: string
  children?: string[]
  bundleUnsupported?: string[]
}

const PREVIEW_TTL_MS = 15 * 60_000
const PROPOSAL_TTL_MS = 15 * 60_000

/** Default domains for an MCP URL: the endpoint host only. */
export function hostOf(url: string): string[] {
  try {
    return [new URL(url).origin]
  } catch {
    throw new ConnectorError('connect_failed', `地址不对：${url}`)
  }
}

/** Runtime allowlist: exact remote endpoint origin, other declared hosts, issuer. */
function runtimeAllowlist(kind: ConnectorKind, declared: string[], ref: string, issuer?: string): string[] {
  let out = [...declared]
  if (kind === 'mcp_remote' && !ref.includes('${')) {
    const url = new URL(ref)
    const host = url.hostname.toLowerCase().replace(/\.$/, '')
    out = out.filter((entry) => {
      try {
        return new URL(entry.includes('://') ? entry : `http://${entry}`).hostname.toLowerCase().replace(/\.$/, '') !== host
      } catch {
        return true
      }
    })
    out.push(url.origin)
  }
  if (issuer) out.push(issuer)
  return out
}

export class ConnectorService {
  readonly #config: ApiConfig
  readonly #paths: Paths
  readonly #store: ConnectorStore
  readonly #runtime: McpRuntime
  readonly #egress: ConnectorEgress
  readonly #index: ConnectorIndex
  readonly #discover: ConnectorSearch
  readonly #previews = new Map<string, PreviewRecord>()
  readonly #catalog: SkillCatalog
  readonly #oauth: OAuthStore
  readonly #exec: (taskId: string, userId: string, command: string, env?: Record<string, string>) => Promise<{ exitCode: number; stdout: string; stderr: string }>
  readonly #projectOf: (taskId: string) => string | null
  readonly #models: import('../models/service.js').ModelService | undefined
  readonly #wake = new DueTimer(() => {
    if (!this.#store.db.open) {
      this.#wake.cancel()
      return
    }
    this.#sweep()
    this.#arm()
  })

  constructor(deps: {
    config: ApiConfig
    paths: Paths
    store: ConnectorStore
    runtime: McpRuntime
    egress: ConnectorEgress
    exec: (taskId: string, userId: string, command: string, env?: Record<string, string>) => Promise<{ exitCode: number; stdout: string; stderr: string }>
    projectOf?: (taskId: string) => string | null
    models?: import('../models/service.js').ModelService
  }) {
    this.#config = deps.config
    this.#paths = deps.paths
    this.#store = deps.store
    this.#runtime = deps.runtime
    this.#egress = deps.egress
    this.#exec = deps.exec
    this.#projectOf = deps.projectOf ?? (() => null)
    this.#models = deps.models
    this.#catalog = new SkillCatalog(deps.store.db)
    this.#oauth = new OAuthStore(deps.store.db, deps.store.crypto)
    this.#index = new ConnectorIndex(deps.store.db, { proxy: deps.config.connectorProxy, allowPrivate: deps.config.connectorAllowPrivate !== false })
    this.#discover = new ConnectorSearch(
      {
        index: this.#index,
        store: deps.store,
        preview: (userId, input) => this.preview(userId, input),
        install: (userId, previewId, change) => this.install(userId, previewId, change),
        localizeSkills: (userId, connectorId) => this.localizeSkills(userId, connectorId),
        createProposal: (userId, taskId, items) => this.createProposal(userId, taskId, items),
        consumeProposal: (userId, taskId, source, ref) => this.consumeProposal(userId, taskId, source, ref),
        releaseProposal: (userId, taskId, source, ref) => this.releaseProposal(userId, taskId, source, ref),
      },
      deps.config,
    )
    this.#arm()
  }

  /** Expire at the earliest TTL; no previews means no timer. */
  #arm(): void {
    let soonest = Number.POSITIVE_INFINITY
    for (const record of this.#previews.values()) soonest = Math.min(soonest, record.createdAt + PREVIEW_TTL_MS)
    if (Number.isFinite(soonest)) this.#wake.at(soonest)
    else this.#wake.cancel()
  }

  /** Stop the sweep before the db closes. */
  stop(): void {
    this.#wake.cancel()
  }

  #sweep(): void {
    const now = Date.now()
    this.#store.db.prepare('DELETE FROM connector_proposals WHERE expires_at < ? OR used_at < ?').run(now, now - 86_400_000)
    this.#oauth.sweep(now)
    for (const [id, record] of this.#previews) {
      if (now - record.createdAt < PREVIEW_TTL_MS) continue
      this.#previews.delete(id)
      void this.#runtime.close(record.userId, record.id).catch(() => undefined)
      void this.#egress.release(record.host).catch(() => undefined)
      void rm(path.join(this.#config.dataDir, 'connector-tmp', id), { recursive: true, force: true })
      if (record.installDir?.startsWith('/home/.connectors/')) {
        void rm(path.join(this.#paths.home(record.userId), record.installDir.replace(/^\/home\//, '')), { recursive: true, force: true })
      }
      if (record.kind === 'skill') void rm(path.join(this.#paths.home(record.userId), '.skills', id), { recursive: true, force: true })
    }
  }

  get catalog(): SkillCatalog {
    return this.#catalog
  }

  get egress(): ConnectorEgress {
    return this.#egress
  }

  get index(): ConnectorIndex {
    return this.#index
  }

  get discover(): ConnectorSearch {
    return this.#discover
  }

  /**
   * A card's backing record. The browser approves exactly one item and the
   * install consumes that approval once; the model cannot approve itself.
   */
  createProposal(userId: string, taskId: string, items: RecommendItem[]): { id: string; expiresAt: number } {
    const id = randomUUID()
    const now = Date.now()
    const expiresAt = now + PROPOSAL_TTL_MS
    // A newer card replaces any earlier unused one, approved or not.
    this.#store.db.prepare('DELETE FROM connector_proposals WHERE task_id = ? AND used_at IS NULL').run(taskId)
    this.#store.db.prepare('INSERT INTO connector_proposals (id, user_id, task_id, items, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, userId, taskId, JSON.stringify(items), now, expiresAt)
    return { id, expiresAt }
  }

  /** Marks one item approved after a front-end click; returns the answer text. */
  confirmProposal(userId: string, taskId: string, id: string, source: string, ref: string): string {
    const row = this.#store.db
      .prepare('SELECT items FROM connector_proposals WHERE id = ? AND user_id = ? AND task_id = ? AND used_at IS NULL AND expires_at > ?')
      .get(id, userId, taskId, Date.now()) as { items: string } | undefined
    if (!row) throw new ConnectorError('connect_failed', '这张卡过期了，让噜噜重新找一遍')
    const items = JSON.parse(row.items) as RecommendItem[]
    const item = items.find((entry) => entry.source === source && entry.ref === ref)
    if (!item) throw new ConnectorError('connect_failed', '这张卡里没有这个条目')
    this.#store.db.prepare('UPDATE connector_proposals SET approved_source = ?, approved_ref = ?, approved_at = ? WHERE id = ?').run(source, ref, Date.now(), id)
    return `装《${item.title}》`
  }

  /** One-shot check before install; false means the user never clicked. */
  consumeProposal(userId: string, taskId: string, source: string, ref: string): boolean {
    const now = Date.now()
    // Two cards may approve the same item; the newest approval wins.
    const row = this.#store.db
      .prepare('SELECT id FROM connector_proposals WHERE user_id = ? AND task_id = ? AND approved_source = ? AND approved_ref = ? AND used_at IS NULL AND expires_at > ? ORDER BY approved_at DESC LIMIT 1')
      .get(userId, taskId, source, ref, now) as { id: string } | undefined
    if (!row) return false
    return this.#store.db.prepare('UPDATE connector_proposals SET used_at = ? WHERE id = ? AND used_at IS NULL').run(now, row.id).changes === 1
  }

  /** An install that failed before finishing gives the approval back for a retry. */
  releaseProposal(userId: string, taskId: string, source: string, ref: string): void {
    this.#store.db
      .prepare("UPDATE connector_proposals SET used_at = NULL WHERE id = (SELECT id FROM connector_proposals WHERE user_id = ? AND task_id = ? AND approved_source = ? AND approved_ref = ? AND used_at IS NOT NULL AND expires_at > ? ORDER BY used_at DESC LIMIT 1)")
      .run(userId, taskId, source, ref, Date.now())
  }

  /** A new user message voids cards the user did not click. */
  expireOpenProposals(taskId: string): void {
    this.#store.db.prepare('DELETE FROM connector_proposals WHERE task_id = ? AND approved_at IS NULL').run(taskId)
  }

  get store(): ConnectorStore {
    return this.#store
  }

  get oauth(): OAuthStore {
    return this.#oauth
  }

  get oauthOrigin(): string {
    return this.#config.connectorOauthOrigin.trim().replace(/\/$/, '')
  }

  #oauthFetch(id: string, userId: string): typeof fetch {
    const allowed = (): string[] => {
      const row = this.#oauth.getOwned(id, userId)
      if (!row) return []
      const out: string[] = []
      if (row.row.resource) out.push(new URL(row.row.resource).origin)
      if (row.row.issuer) out.push(new URL(row.row.issuer).origin)
      for (const url of [row.discoveryState?.authorizationServerMetadata?.token_endpoint, row.discoveryState?.authorizationServerMetadata?.registration_endpoint]) {
        if (url) out.push(new URL(url).origin)
      }
      return out
    }
    return createEgressFetch({
      allowed,
      allowAny: () => {
        const found = this.#oauth.getOwned(id, userId)
        return found !== undefined && found.row.issuer === null
      },
      followRedirects: false,
      proxy: this.#config.connectorProxy,
      httpsOnly: this.#config.connectorAllowPrivate === false,
      allowPrivate: this.#config.connectorAllowPrivate !== false,
      credentials: true,
    })
  }

  async #withOauthFetch<T>(id: string, userId: string, work: (fetchFn: typeof fetch) => Promise<T>): Promise<T> {
    return work(this.#oauthFetch(id, userId))
  }

  #provider(id: string, userId: string): OAuthProvider | undefined {
    const origin = this.#config.connectorOauthOrigin.trim()
    return origin ? new OAuthProvider(id, userId, origin, this.#oauth, this.#config.connectorAllowPrivate === false) : undefined
  }

  #oauthError(error: unknown, provider: OAuthProvider, before: string[], extra: string[] = []): string {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    const needles = collectNeedles([], before, extractSecrets(provider), extra)
    return redactText(message, needles) || '授权请求失败'
  }

  #declared(row: Record<string, unknown>): string[] {
    const issuer = this.#oauth.getOwned(String(row.id), String(row.user_id))?.row.issuer
    return normalizeDomains([...parseJson<string[]>(String(row.declared_domains)), ...(issuer ? [issuer] : [])])
  }
  #previewRef(record: PreviewRecord): string {
    return fillRef(record.ref, record.values)
  }


  /** Returns the authorization URL the browser should visit. */
  async startOauth(userId: string, sessionId: string, previewId: string): Promise<string> {
    const record = this.#previews.get(previewId)
    if (!record || record.userId !== userId) throw new ConnectorError('connect_failed', '预览过期了，重新看一遍')
    if (!record.oauth || record.kind !== 'mcp_remote') throw new ConnectorError('connect_failed', '这个条目现在不需要授权')
    const provider = this.#provider(previewId, userId)
    if (!provider) throw new ConnectorError('connect_failed', '还没配置授权回调域名')
    const resource = this.#previewRef(record)
    this.#oauth.save(previewId, userId, { resource, sessionId })
    const saved = this.#oauth.getOwned(previewId, userId)?.row.auth_url
    if (!saved) {
      try {
        await this.#withOauthFetch(previewId, userId, (fetchFn) => auth(provider, { serverUrl: resource, fetchFn, ...(record.resourceMetadataUrl ? { resourceMetadataUrl: new URL(record.resourceMetadataUrl) } : {}) }))
      } catch (error) {
        throw new ConnectorError(error instanceof ConnectorError ? error.category : 'connect_failed', this.#oauthError(error, provider, []))
      }
    }
    const url = this.#oauth.getOwned(previewId, userId)?.row.auth_url
    if (!url) throw new ConnectorError('connect_failed', '授权服务没给出跳转地址')
    return url
  }

  /** Continues an authorized preview in the same browser session. */
  async resumeOauth(userId: string, sessionId: string, previewId: string): Promise<PreviewView> {
    const record = this.#previews.get(previewId)
    if (!record || record.userId !== userId) throw new ConnectorError('connect_failed', '预览过期了，重新看一遍')
    record.oauthId = record.oauthId ?? record.id
    const data = this.#oauth.getOwned(record.oauthId, userId)
    const row = data?.row
    const usable = row?.flow_expires_at === null ? Boolean(data?.tokens) : (row?.flow_expires_at ?? 0) > Date.now()
    if (!row || row.session_id !== sessionId || !usable) throw new ConnectorError('oauth_expired', '授权过期了，重新授权')
    const warnings: string[] = []
    record.tools = await this.#runtime.tools(userId, record.id, record.taskId, { ...this.#spec(record), warnings })
    record.warnings = warnings
    record.host = this.#runtime.host(userId, record.id)
    if (record.host) await this.#egress.hold(record.host, userId, record.domains)
    record.oauth = false
    return {
      previewId: record.id,
      name: record.name,
      runtime: '由服务器的 API 代连这个远程 MCP',
      permission: '你填的令牌；对方服务能看到调用参数',
      domains: record.domains,
      tools: record.tools,
      version: record.version,
      license: '未核实',
      docsUrl: '',
      oauth: false,
      unsupported: warnings,
    }
  }

  /** Exchanges the callback code; returns the preview or connector id. */
  async finishOauth(state: string, code: string, sessionId: string, iss: string): Promise<string> {
    const row = this.#oauth.claimState(state, sessionId, iss, Date.now())
    if (!row?.resource) throw new ConnectorError('connect_failed', '授权状态或发行者对不上，重新授权')
    const resource = row.resource
    const provider = this.#provider(row.connector_id, row.user_id)
    if (!provider) throw new ConnectorError('connect_failed', '还没配置授权回调域名')
    const before = extractSecrets(provider)
    try {
      await this.#withOauthFetch(row.connector_id, row.user_id, (fetchFn) => auth(provider, { serverUrl: resource, authorizationCode: code, fetchFn }))
    } catch (error) {
      throw new ConnectorError(error instanceof ConnectorError ? error.category : 'connect_failed', this.#oauthError(error, provider, before, [code]))
    }
    // The authorized preview stays usable for one install, then is swept.
    this.#oauth.save(row.connector_id, row.user_id, { codeVerifier: undefined, authUrl: null, flow: Date.now() + PREVIEW_TTL_MS })
    return row.connector_id
  }

  #skillEntry(source: SkillSource): { entry: Partial<CatalogEntry>; kind: 'skill'; source: 'skill_git' } {
    return {
      entry: {
        title: source.subpath?.split('/').pop() ?? `${source.url.split('/').at(-2)}/${source.url.split('/').at(-1)}`,
        runtime: '技能说明和脚本在沙箱里跑，按说明用',
        permission: '脚本以你自己的身份读写沙箱文件',
        license: '',
        fields: [],
        skills: { url: source.url, subpath: source.subpath, source: source.source, ref: source.commitRef },
      },
      kind: 'skill',
      source: 'skill_git',
    }
  }

  async #entryFor(input: PreviewInput, previewId: string, userId: string): Promise<{ entry: Partial<CatalogEntry>; kind: ConnectorKind; source: ConnectorSource; item?: IndexItem; spec?: InstallSpec; stagedDir?: string }> {
    if (input.catalogId) {
      const entry = catalogEntry(input.catalogId)
      if (!entry) throw new ConnectorError('connect_failed', `没有这个精选条目：${input.catalogId}`)
      return { entry, kind: entry.kind, source: entry.source }
    }
    if (input.source && input.ref) {
      const item = this.#index.item(input.source, input.ref)
      const spec = await this.#index.resolve(input.source, input.ref)
      if (spec.kind === 'unsupported') throw new ConnectorError('connect_failed', spec.reason)
      const staged = spec.kind === 'mcp_stdio' && spec.runtime === 'mcpb'
        ? await stageMcpb({
            url: spec.identifier,
            sha256: spec.digest ?? '',
            dataDir: this.#config.dataDir,
            home: this.#paths.home(userId),
            previewId,
            proxy: this.#config.connectorProxy,
            allowPrivate: this.#config.connectorAllowPrivate !== false,
          })
        : undefined
      if (spec.kind === 'skill') {
        return {
          entry: {
            title: item.title,
            description: item.description,
            docsUrl: item.docsUrl,
            license: item.license || '未核实',
            runtime: '技能说明和脚本在沙箱里跑，按说明用',
            permission: '脚本以你自己的身份读写沙箱文件',
            domains: spec.domains,
            fields: [],
            skills: spec.git,
          },
          kind: 'skill',
          source: 'index',
          item,
          spec,
        }
      }
      if (spec.kind === 'bundle') {
        return {
          entry: {
            title: item.title,
            description: item.description,
            docsUrl: item.docsUrl,
            license: item.license || '未核实',
            runtime: '插件里的技能和 MCP 分开装；不支持的部分会列出',
            permission: '和单独安装相同，按每个子项的告知',
            domains: spec.domains,
            fields: [],
            bundle: spec.items,
            bundleUnsupported: spec.unsupported,
          },
          kind: 'skill',
          source: 'index',
          item,
          spec,
        }
      }
      const entry: Partial<CatalogEntry> = {
        title: item.title,
        description: item.description,
        docsUrl: item.docsUrl,
        license: item.license || '未核实',
        runtime: spec.kind === 'mcp_remote' ? '由服务器的 API 代连这个远程 MCP' : '在服务器的沙箱里运行（单独用户，令牌只给这个进程）',
        permission: spec.kind === 'mcp_remote' ? '你填的令牌；对方服务能看到调用参数' : '这个包能读写沙箱里你的文件；令牌按你填的给',
        domains: spec.domains,
        fields: [...spec.fields, ...(staged?.fields ?? [])].map((field) => catalogField(field)),
        mcp: spec.kind === 'mcp_remote'
          ? { url: spec.url, headers: spec.headers }
          : staged
            ? { package: spec.identifier, version: spec.version, args: staged.args, env: staged.env, command: staged.command, pkgRuntime: 'mcpb' }
            : { package: spec.identifier, version: spec.version, args: spec.args, env: spec.env, pkgRuntime: spec.runtime },
      }
      return { entry, kind: spec.kind, source: 'index', item, spec, stagedDir: staged?.dir }
    }
    if (input.url && isSkillSource(input.url)) return this.#skillEntry(parseSkillSource(input.url))
    if (input.url) {
      const url = validUrl(input.url)
      return {
        entry: {
          title: new URL(url).origin,
          runtime: '由服务器的 API 代连这个远程 MCP',
          permission: '你填的令牌（可选）；对方服务能看到调用参数',
          domains: hostOf(url),
          fields: [{ key: 'token', label: '令牌（可选）', secret: true, optional: true }],
          mcp: { url, headers: { Authorization: 'Bearer ${token}' } },
        },
        kind: 'mcp_remote',
        source: 'url',
      }
    }
    if (input.npm) {
      const name = input.npm.trim()
      if (!/^(@[\w.-]+\/)?[\w.-]+$/.test(name)) throw new ConnectorError('connect_failed', `npm 包名不对：${name}`)
      return {
        entry: { title: name, runtime: '在服务器的沙箱里运行（单独用户，令牌只给这个进程）', permission: '这个包能读写沙箱里你的文件；令牌按你填的给', fields: [] },
        kind: 'mcp_stdio',
        source: 'npm',
      }
    }
    if (input.git) return this.#skillEntry(parseSkillSource(input.git))
    throw new ConnectorError('connect_failed', '要给精选目录、MCP 地址、npm 包或技能地址之一')
  }

  async preview(userId: string, input: PreviewInput): Promise<PreviewView> {
    const previewId = randomUUID()
    const { entry, kind, source, item, spec, stagedDir } = await this.#entryFor(input, previewId, userId)
    const fields = entry.fields ?? []
    const values = mailValues(fields, input.fields, entry.id === 'email')
    for (const field of fields) {
      if (!field.optional && values[field.key] === '' && !field.value) {
        throw new ConnectorError('connect_failed', `还差 ${field.label}`)
      }
    }
    const templateFields = Object.fromEntries(fields.filter((field) => !field.secret).map((field) => [field.key, values[field.key] ?? '']))
    const secretFields = Object.fromEntries(fields.filter((field) => field.secret).map((field) => [field.key, values[field.key] ?? '']))
    if (secretFields.token === '') delete secretFields.token

    const taskId = `cb-${randomBytes(6).toString('hex')}`
    const record: PreviewRecord = {
      id: previewId,
      userId,
      createdAt: Date.now(),
      taskId,
      kind,
      source,
      catalogId: input.catalogId ?? null,
      name: entry.title ?? kind,
      ref: '',
      version: null,
      contentHash: null,
      domains: normalizeDomains(entry.domains ?? []),
      env: {},
      headers: {},
      args: [],
      secretKeys: fields.filter((field) => field.secret).map((field) => field.key),
      values: { ...values },
      tools: [],
      host: '',
      installDir: null,
      hintSource: fields.find((field) => field.secret)?.key ?? 'token',
      license: '',
    }

    if (input.oauthId) {
      const target = spec?.kind === 'mcp_remote' ? fillRef(spec.url, values) : entry.mcp?.url
      if (kind !== 'mcp_remote' || !target) throw new ConnectorError('connect_failed', '这个条目不用授权')
      if (!this.#oauth.claim(input.oauthId, userId, target, Date.now())) {
        throw new ConnectorError('token_invalid', '授权已用过或过期，重新授权')
      }
      record.oauthId = input.oauthId
    }
    if (stagedDir) record.installDir = stagedDir
    if (item) {
      record.indexSource = item.source
      record.indexRef = item.ref
      record.name = item.title
    }
    if (spec && spec.kind !== 'unsupported') {
      if (spec.kind !== 'bundle') record.version = spec.version
      if (spec.kind === 'mcp_remote') {
        record.ref = fillRef(spec.url, templateFields).trim()
        record.domains = normalizeDomains([...spec.domains.filter((domain) => !domain.includes('{')), ...hostOf(record.ref)])
      } else if (spec.kind === 'skill') {
        record.ref = spec.git.url
        record.domains = normalizeDomains(spec.domains)
      } else if (spec.kind === 'bundle') {
        record.domains = normalizeDomains(spec.domains)
      } else {
        record.ref = `${spec.identifier}@${spec.version}`
        record.domains = normalizeDomains(spec.domains)
      }
    }

    try {
      if (entry.bundle) {
        await this.#previewBundle(record, entry.bundle as InstallSpec[], entry.bundleUnsupported ?? [])
      } else if (kind === 'email') {
        record.ref = values.email ?? ''
        record.env = { ...templateFields }
        validateMail(record.env, values)
        const client = await ImapClient.open(mailAccount({ env_json: JSON.stringify(record.env) }, values))
        try {
          await client.listMailboxes()
        } finally {
          client.close()
        }
        record.tools = emailTools()
      } else if (kind === 'skill') {
        await this.#previewSkill(record, input, entry)
      } else if (kind === 'mcp_remote') {
        record.ref = record.ref || entry.mcp?.url || validUrl(input.url ?? '')
        const leftover = [...record.ref.matchAll(/\$\{(\w+)\}/g)].map((match) => match[1] as string)
        const unknown = leftover.filter((key) => !record.secretKeys.includes(key))
        if (unknown.length > 0) throw new ConnectorError('connect_failed', `地址里的变量 ${unknown.join('、')} 不是安装页的密钥字段`)
        record.domains = normalizeDomains([...record.domains, ...(entry.domains ?? []), ...hostOf(record.ref)])
        record.headers = entry.mcp?.headers ?? {}
        const warnings: string[] = []
        let metadataUrl: string | undefined
        const onResponse = (response: Response): void => {
          if (response.status !== 401) return
          metadataUrl = /resource_metadata="([^"]+)"/i.exec(response.headers.get('www-authenticate') ?? '')?.[1] ?? metadataUrl
        }
        try {
          record.tools = await this.#runtime.tools(userId, record.id, taskId, { ...this.#spec(record, secretFields), warnings, onResponse })
          record.warnings = warnings
          record.host = this.#runtime.host(userId, record.id)
          if (record.host) await this.#egress.hold(record.host, userId, record.domains)
        } catch (error) {
          if (!(error instanceof UnauthorizedError) || !this.#provider(record.oauthId ?? record.id, userId)) throw error
          record.oauth = true
          record.resourceMetadataUrl = metadataUrl
          record.warnings = warnings
          record.tools = []
        }
      } else {
        await this.#previewStdio(record, input, entry, values)
      }
    } catch (error) {
      if (stagedDir) await rm(path.join(this.#paths.home(userId), stagedDir.replace(/^\/home\//, '')), { recursive: true, force: true }).catch(() => undefined)
      throw this.#wrap(error)
    }

    this.#previews.set(record.id, record)
    this.#arm()
    return {
      previewId: record.id,
      name: record.name,
      runtime: entry.runtime ?? '',
      permission: entry.permission ?? '',
      domains: record.domains,
      tools: record.tools,
      version: record.version,
      license: record.license || entry.license || '没写许可证',
      docsUrl: entry.docsUrl ?? '',
      oauth: record.oauth === true,
      unsupported: [...(record.bundleUnsupported ?? []), ...(record.warnings ?? [])],
    }
  }

  async #previewBundle(record: PreviewRecord, specs: InstallSpec[], unsupported: string[]): Promise<void> {
    record.children = []
    record.tools = []
    record.domains = []
    record.bundleUnsupported = unsupported
    for (const spec of specs) {
      const child = await this.#previewChild(record.userId, spec, record.taskId)
      record.children.push(child.id)
      record.tools.push(...child.tools)
      record.domains = normalizeDomains([...record.domains, ...child.domains])
    }
  }

  async #previewChild(userId: string, spec: InstallSpec, taskId: string): Promise<PreviewRecord> {
    const id = randomUUID()
    const child: PreviewRecord = {
      id,
      userId,
      createdAt: Date.now(),
      taskId,
      kind: spec.kind === 'skill' ? 'skill' : 'mcp_remote',
      source: 'index',
      catalogId: null,
      name: spec.kind === 'skill' ? (spec.git.subpath?.split('/').pop() ?? 'skill') : new URL(spec.kind === 'mcp_remote' ? spec.url : 'https://x').hostname,
      ref: '',
      version: null,
      contentHash: null,
      domains: [],
      env: {},
      headers: {},
      args: [],
      secretKeys: [],
      values: {},
      tools: [],
      host: '',
      installDir: null,
      hintSource: 'token',
      license: '',
    }
    if (spec.kind === 'skill') {
      await this.#previewSkill(child, {}, { skills: spec.git, domains: spec.domains })
    } else if (spec.kind === 'mcp_remote') {
      child.ref = spec.url
      child.headers = spec.headers
      child.domains = normalizeDomains(spec.domains)
      child.tools = await this.#runtime.tools(userId, id, taskId, this.#spec(child))
      child.host = this.#runtime.host(userId, id)
      if (child.host) await this.#egress.hold(child.host, userId, child.domains)
    }
    this.#previews.set(id, child)
    return child
  }

  async #previewStdio(record: PreviewRecord, input: PreviewInput, entry: Partial<CatalogEntry>, values: Record<string, string>): Promise<void> {
    await this.#ensureProxyShim(record.taskId, record.userId)
    const pkg = entry.mcp?.package ?? input.npm?.trim() ?? ''
    if (!pkg) throw new ConnectorError('connect_failed', '缺包名')
    const version = entry.mcp?.version ?? (await resolveVersion(pkg, input.fields?.version, this.#config))
    const dir = `/home/.connectors/${record.id}`
    record.installDir = dir
    const extra = (entry.mcp?.args ?? []).filter(Boolean)
    record.args = extra
    if (entry.mcp?.pkgRuntime === 'mcpb') {
      const command = entry.mcp.command ?? ''
      record.ref = (`${command} ${extra.map(shQuote).join(' ')}`).trim()
    } else if (entry.mcp?.pkgRuntime === 'pypi') {
      const bin = await this.#pypiInstall(record.taskId, record.userId, dir, pkg, version)
      record.ref = (`${dir}/venv/bin/${bin}` + (extra.length ? ` ${extra.map(shQuote).join(' ')}` : '')).trim()
    } else {
      const installed = await this.#npmInstall(record.taskId, record.userId, dir, `${pkg}@${version}`)
      if (!installed) throw new ConnectorError('upstream_error', `安装 ${pkg}@${version} 失败`)
      const bin = await readBin(this.#paths.home(record.userId), dir, pkg)
      const template = entry.mcp?.command ?? `node "{dir}/node_modules/${pkg}/${bin.split('/node_modules/' + pkg + '/')[1] ?? ''}"`
      record.ref = (template.replaceAll('{dir}', dir) + (extra.length ? ` ${extra.map(shQuote).join(' ')}` : '')).trim()
    }
    record.version = version
    record.env = { ...(entry.mcp?.env ?? {}) }
    const secretRef = new RegExp(`\\$\\{?(?:${record.secretKeys.join('|')})\\}?`)
    if (record.secretKeys.length > 0 && (secretRef.test(record.ref) || record.args.some((arg) => secretRef.test(arg)))) {
      throw new ConnectorError('connect_failed', '命令或参数里不能直接写秘密，改放到 env')
    }
    record.domains = normalizeDomains([...(entry.domains ?? []), ...(input.fields?.domains?.split(/[\s,]+/) ?? [])])
    record.tools = await this.#runtime.tools(record.userId, record.id, record.taskId, this.#spec(record, values), async (host) => {
      record.host = host
      await this.#egress.hold(host, record.userId, record.domains, record.id)
    })
    record.host = this.#runtime.host(record.userId, record.id)
  }

  async previewZip(userId: string, file: string, fields?: Record<string, string>): Promise<PreviewView> {
    const record: PreviewRecord = {
      id: randomUUID(),
      userId,
      createdAt: Date.now(),
      taskId: `cb-${randomBytes(6).toString('hex')}`,
      kind: 'skill',
      source: 'skill_zip',
      catalogId: null,
      name: '技能',
      ref: '',
      version: null,
      contentHash: createHash('sha256').update(await readFile(file)).digest('hex'),
      domains: [],
      env: {},
      headers: {},
      args: [],
      secretKeys: [],
      values: {},
      tools: [],
      host: '',
      installDir: null,
      hintSource: 'token',
      license: '',
    }
    const tmp = path.join(this.#config.dataDir, 'connector-tmp', record.id)
    await mkdir(tmp, { recursive: true })
    try {
      const out = path.join(tmp, 'out')
      await safeExtractZip(file, out)
      let root = out
      if (!(await readFile(path.join(out, 'SKILL.md'), 'utf8').then(() => true, () => false))) {
        const dirs = (await readdir(out, { withFileTypes: true })).filter((entry) => entry.isDirectory())
        const withSkill = []
        for (const dir of dirs) {
          if (await readFile(path.join(out, dir.name, 'SKILL.md'), 'utf8').then(() => true, () => false)) withSkill.push(dir.name)
        }
        if (withSkill.length !== 1) throw new ConnectorError('upstream_error', '压缩包根目录要有 SKILL.md，或者只有一个带 SKILL.md 的文件夹')
        root = path.join(out, withSkill[0] as string)
      }
      const skills = await readSkills(root)
      const dir = `/home/.skills/${record.id}`
      record.installDir = dir
      const host = path.join(this.#paths.home(userId), '.skills', record.id)
      await mkdir(host, { recursive: true })
      for (const skill of skills) await cp(skill.dir, path.join(host, skill.name), { recursive: true })
      await chmodTree(host, 0o777)
      record.tools = skillTools(skills, dir)
      record.domains = normalizeDomains((fields?.domains ?? '').split(/[\s,]+/))
      record.name = skills[0]?.name ?? 'skill'
      this.#previews.set(record.id, record)
      this.#arm()
      return {
        previewId: record.id,
        name: record.name,
        runtime: '技能说明和脚本在沙箱里跑，按说明用',
        permission: '脚本以你自己的身份读写沙箱文件',
        domains: record.domains,
        tools: record.tools,
        version: null,
        license: '未核实',
        docsUrl: '',
        oauth: false,
      }
    } catch (error) {
      await rm(tmp, { recursive: true, force: true })
      throw this.#wrap(error)
    }
  }

  async #previewSkill(record: PreviewRecord, input: PreviewInput, source?: Partial<CatalogEntry>): Promise<void> {
    const entry = input.catalogId ? catalogEntry(input.catalogId) : source
    const url = entry?.skills?.url ?? input.git?.trim() ?? ''
    const tmp = path.join(this.#config.dataDir, 'connector-tmp', record.id)
    const staging = path.join(this.#config.dataDir, 'connector-tmp', `${record.id}-out`)
    const dir = `/home/.skills/${record.id}`
    const home = path.join(this.#paths.home(record.userId), '.skills', record.id)
    record.installDir = dir
    let copied = false
    try {
      const commit = input.commit?.trim() || entry?.skills?.commit || (await remoteHead(this.#config, url, entry?.skills?.ref))
      await cloneAt(this.#config, url, commit, tmp)
      await measureTree(tmp)
      const root = entry?.skills?.subpath ? path.join(tmp, entry.skills.subpath) : tmp
      const info = await lstat(root).catch(() => null)
      if (!info?.isDirectory() || info.isSymbolicLink() || !(await realWithin(tmp, root))) {
        throw new ConnectorError('no_skill', '技能目录不存在或跑出了仓库')
      }
      const skills = await readSkills(root)
      const licenses = new Set<string>()
      for (const skill of skills) licenses.add(await skillLicense(tmp, skill.dir, skill.license))
      record.license = [...licenses].join('、')
      record.ref = entry?.skills?.source ?? (entry?.skills?.subpath ? `${url}/tree/${entry.skills.commit ?? entry.skills.ref ?? 'HEAD'}/${entry.skills.subpath}` : url)
      record.version = commit
      record.contentHash = commit
      await rm(staging, { recursive: true, force: true })
      for (const skill of skills) await copySkill(skill, path.join(staging, skill.name))
      await rm(home, { recursive: true, force: true })
      copied = true
      await mkdir(home, { recursive: true })
      for (const skill of skills) await cp(path.join(staging, skill.name), path.join(home, skill.name), { recursive: true })
      record.tools = skillTools(skills, dir)
      record.domains = normalizeDomains([...(entry?.domains ?? []), ...hostOf(url)])
      if (entry?.tools) {
        for (const tool of entry.tools) {
          const ok = await this.#npmInstall(record.taskId, record.userId, '/home/.tools', `${tool.package}@${tool.version}`)
          if (!ok) throw new ConnectorError('upstream_error', `安装 ${tool.package}@${tool.version} 失败`)
          await writeBin(this.#paths.home(record.userId), tool.bin)
        }
      }
      if (entry?.auth === 'args' && entry.tools?.[0]) {
        // Values travel on stdin through a pty, never in argv: `ps` stays clean
        // and the Agent's uid cannot read this process's /proc environ either.
        const out = await this.#exec(
          record.taskId,
          record.userId,
          `printf '%s\n%s\n' "$WECOM_BOT_ID" "$WECOM_BOT_SECRET" | script -qec "${entry.tools[0].bin} auth init --manual" /dev/null`,
          {
            HOME: '/home',
            WECOM_BOT_ID: record.values.bot_id ?? '',
            WECOM_BOT_SECRET: record.values.bot_secret ?? '',
            http_proxy: this.#config.sandboxHttpProxy,
            https_proxy: this.#config.sandboxHttpProxy,
          },
        )
        if (out.exitCode !== 0) throw new ConnectorError('token_invalid', `企业微信授权没过：${(out.stderr || out.stdout).slice(-300)}`)
      }
    } catch (error) {
      if (copied) await rm(home, { recursive: true, force: true }).catch(() => undefined)
      throw this.#wrap(error)
    } finally {
      await rm(tmp, { recursive: true, force: true }).catch(() => undefined)
      await rm(staging, { recursive: true, force: true }).catch(() => undefined)
    }

  }

  /** Host-side npm run inside the sandbox as the connector uid. */
  async #npmInstall(taskId: string, userId: string, dir: string, spec: string): Promise<boolean> {
    const command = `mkdir -p "${dir}" && cd "${dir}" && npm install --no-audit --no-fund --omit=dev "${spec}" 2>&1`
    const result = await this.#exec(taskId, userId, command, {
      npm_config_cache: '/tmp/npm-cache',
      http_proxy: this.#config.sandboxHttpProxy,
      https_proxy: this.#config.sandboxHttpProxy,
      HTTP_PROXY: this.#config.sandboxHttpProxy,
      HTTPS_PROXY: this.#config.sandboxHttpProxy,
    })
    if (result.exitCode !== 0) {
      process.stderr.write(`[connector-install] ${spec} exit ${result.exitCode}: ${result.stderr.slice(-500)}\n`)
      return false
    }
    await chmodTree(this.#paths.home(userId), 0o777)
    return true
  }

  /** Builds a locked venv, runs one help smoke, and returns the console script. */
  async #pypiInstall(taskId: string, userId: string, dir: string, pkg: string, version: string): Promise<string> {
    const lines = [`${pkg}==${version}`, ...constraintsFor(pkg, version)]
    const proxy = this.#config.sandboxHttpProxy
    const quote = shQuote(dir)
    const command = [
      `mkdir -p ${quote}/venv`,
      `cd ${quote}`,
      `printf '%s\\n' ${lines.map(shQuote).join(' ')} > requirements.txt`,
      '/usr/local/bin/uv venv --python /usr/bin/python3 venv',
      '/usr/local/bin/uv pip compile requirements.txt --python venv/bin/python -o requirements.lock',
      '/usr/local/bin/uv pip install --python venv/bin/python -r requirements.lock',
      `find venv/bin -maxdepth 1 -type f -perm -u+x -printf '%f\\n'`,
    ].join(' && ')
    const result = await this.#exec(taskId, userId, command, {
      HOME: '/home',
      UV_CACHE_DIR: `${dir}/uv`,
      UV_PYTHON_DOWNLOADS: 'never',
      UV_DEFAULT_INDEX: 'https://pypi.tuna.tsinghua.edu.cn/simple',
      http_proxy: proxy,
      https_proxy: proxy,
      HTTP_PROXY: proxy,
      HTTPS_PROXY: proxy,
    })
    if (result.exitCode !== 0) throw new ConnectorError('upstream_error', `安装 ${pkg}==${version} 失败：${result.stderr.slice(-300)}`)
    const names = result.stdout.split('\n').map((name) => name.trim()).filter(Boolean)
    const base = pkg.split('/').pop()?.replace(/^server-/, '') ?? ''
    const bin = names.includes(base) ? base : names.find((name) => name.includes(base)) ?? names[0]
    if (!bin) throw new ConnectorError('upstream_error', '包装好但没有可执行入口')
    const smoke = await this.#exec(taskId, userId, `cd ${quote} && timeout 10 venv/bin/${shQuote(bin)} --help 2>&1 | tail -20`, {
      HOME: '/home',
      UV_PYTHON_DOWNLOADS: 'never',
    })
    if (/Traceback|ImportError|ModuleNotFoundError/.test(smoke.stdout)) {
      throw new ConnectorError('upstream_error', `启动冒烟没过：${smoke.stdout.slice(-300)}`)
    }
    await chmodTree(this.#paths.home(userId), 0o777)
    return bin
  }

  /** Node 22.20's fetch ignores proxy vars; preload a dispatcher for servers. */
  async #ensureProxyShim(taskId: string, userId: string): Promise<void> {
    const dir = path.join(this.#paths.home(userId), '.tools')
    const file = path.join(dir, 'proxy.mjs')
    if (await readFile(file, 'utf8').then(() => true, () => false)) return
    await mkdir(dir, { recursive: true })
    const proxy = this.#config.sandboxHttpProxy
    const install = await this.#exec(taskId, userId, 'cd /home/.tools && npm install --no-audit --no-fund --omit=dev undici@7', {
      npm_config_cache: '/tmp/npm-cache',
      http_proxy: proxy,
      https_proxy: proxy,
      HTTP_PROXY: proxy,
      HTTPS_PROXY: proxy,
    })
    if (install.exitCode !== 0) throw new ConnectorError('upstream_error', `装代理补丁失败：${install.stderr.slice(-300)}`)
    await writeFile(
      file,
      "import { createRequire } from 'node:module'\nconst require = createRequire(import.meta.url)\nconst p=process.env.HTTPS_PROXY||process.env.https_proxy\nif(p){const u=require('/home/.tools/node_modules/undici');u.setGlobalDispatcher(new u.ProxyAgent(p))}\n",
      { mode: 0o644 },
    )
    await chmodTree(this.#paths.home(userId), 0o777)
  }

  #specOf(row: Record<string, unknown>, values: Record<string, string>) {
    const kind = row.kind as ConnectorKind
    const id = String(row.id)
    const userId = String(row.user_id)
    const oauth = this.#oauth.getOwned(id, userId)
    const provider = kind === 'mcp_remote' ? this.#provider(id, userId) : undefined
    const ref = fillRef(String(row.ref), values)
    return {
      kind,
      name: String(row.name),
      ref,
      env: fillValues(parseJson<Record<string, string>>(String(row.env_json)), values),
      headers: fillValues(parseJson<Record<string, string>>(String(row.headers_json)), values),
      args: fillValues(Object.fromEntries(parseJson<string[]>(String(row.args_json ?? '[]')).map((arg, index) => [String(index), arg])), values),
      domains: runtimeAllowlist(kind, parseJson<string[]>(String(row.declared_domains)), ref, oauth?.row.issuer ?? undefined),
      values,
      ...(provider ? { authProvider: provider } : {}),
      ...(provider && oauth ? { oauthFetch: this.#oauthFetch(id, userId) } : {}),
    }
  }

  #spec(record: PreviewRecord, values = record.values) {
    const id = record.oauthId ?? record.id
    const provider = record.kind !== 'mcp_remote' ? undefined : this.#provider(id, record.userId)
    const oauth = this.#oauth.getOwned(id, record.userId)
    const ref = fillRef(record.ref, values)
    return {
      kind: record.kind,
      name: record.name,
      ref,
      env: fillValues(record.env, values),
      headers: fillValues(record.headers, values),
      args: fillValues(Object.fromEntries(record.args.map((arg, index) => [String(index), arg])), values),
      domains: runtimeAllowlist(record.kind, record.domains, ref, oauth?.row.issuer ?? undefined),
      values,
      ...(provider ? { authProvider: provider } : {}),
      ...(provider && oauth ? { oauthFetch: this.#oauthFetch(id, record.userId) } : {}),
      ...(record.kind === 'mcp_remote' && !oauth ? { previewOAuth: true } : {}),
    }
  }

  #wrap(error: unknown): ConnectorError {
    if (error instanceof ConnectorError) return error
    const message = (error instanceof Error ? error.message : String(error))
      .replaceAll(this.#config.dataDir, '')
      .replaceAll(this.#paths.root, '')
    return new ConnectorError(classifyError(error), message)
  }

  /** Saves a previewed connector and tests it once. */
  async install(userId: string, previewId: string, change: { name?: string; domains?: string[]; bundleId?: string }): Promise<{ id: string; catalogId: string; tools: number; skills: { id: string; title: string; line: string; allowedTools: string[]; translated: boolean }[]; childIds?: string[]; error: { category: ConnectorErrorCategory; message: string } | null }> {
    const record = this.#previews.get(previewId)
    if (!record || record.userId !== userId) throw new ConnectorError('connect_failed', '预览过期了，重新看一遍')
    this.#previews.delete(previewId)
    if (record.children !== undefined && record.children.length === 0) {
      await this.#destroyTask(record.taskId, userId)
      throw new ConnectorError('invalid_input', '这个插件里没有能安装的技能或 MCP')
    }
    if (record.children !== undefined) {
      const bundleId = randomUUID()
      const childIds: string[] = []
      let tools = 0
      let error: { category: ConnectorErrorCategory; message: string } | null = null
      const skills: { id: string; title: string; line: string; allowedTools: string[]; translated: boolean }[] = []
      for (const childId of record.children) {
        const result = await this.install(userId, childId, { bundleId })
        childIds.push(result.id)
        tools += result.tools
        skills.push(...result.skills)
        error ??= result.error
      }
      await this.#destroyTask(record.taskId, userId)
      return { id: bundleId, catalogId: record.catalogId ?? '', tools, skills, childIds, error }
    }
    const domains = normalizeDomains(change.domains ?? record.domains)
    if (record.kind === 'email') validateMail(record.env, record.values)
    if (record.oauthId) {
      const row = this.#oauth.getOwned(record.oauthId, userId)
      if (!row || row.row.user_id !== userId || row.row.resource !== this.#previewRef(record)) {
        throw new ConnectorError('token_invalid', '授权不属于这个预览，重新授权')
      }
    }
    const id = randomUUID()
    let moved = false
    if (record.kind === 'skill') {
      try {
        await rename(path.join(this.#paths.home(userId), '.skills', record.id), path.join(this.#paths.home(userId), '.skills', id))
        moved = true
      } catch {
        await this.#destroyTask(record.taskId, userId)
        throw new ConnectorError('not_installed', '预览文件已失效，请重新预览')
      }
      record.tools = record.tools.map((tool) => ({
        ...tool,
        ...(tool.dir ? { dir: tool.dir.replace(`/home/.skills/${record.id}`, `/home/.skills/${id}`) } : {}),
        ...(tool.base ? { base: tool.base.replace(`/home/.skills/${record.id}`, `/home/.skills/${id}`) } : {}),
      }))
    }
    try {
      const view = this.#store.create(
        {
          id,
          userId,
          kind: record.kind,
          source: record.source,
          catalogId: record.catalogId,
          name: (change.name ?? record.name).slice(0, 80),
          ref: record.ref,
          version: record.version,
          contentHash: record.contentHash,
          license: record.license,
          domains,
          env: record.env,
          headers: record.headers,
          args: record.args,
          secretKeys: record.secretKeys,
          tools: record.tools,
          bundleId: change.bundleId ?? null,
        },
        { values: record.values },
        record.values[record.hintSource] ?? '',
      )
      const skills = record.kind === 'skill' ? this.#catalog.install(view.id, userId, record.tools) : []
      if (record.kind === 'skill') {
        for (const skill of skills) void this.#localizeSkill(userId, skill.id).catch(() => undefined)
      }
      if (record.indexSource && record.indexRef) {
        // The description is a nicety; a pruned index row must not fail the install.
        try {
          const item = this.#index.item(record.indexSource, record.indexRef)
          const saved = { original: item.description, sourceUrl: item.docsUrl || item.repoUrl, version: item.version }
          await Promise.all([remember(this.#config, `installed:${view.id}`, saved), remember(this.#config, `market:${item.source}:${item.ref}`, saved)])
        } catch {
          // Keep the installed row; the detail falls back to the tool list.
        }
      }
      if (record.oauthId ?? record.oauth) {
        const adopted = this.#oauth.adopt(record.oauthId ?? record.id, view.id, userId)
        if (!adopted) {
          this.#store.remove(userId, view.id)
          throw new ConnectorError('token_invalid', '授权在安装前失效了，重新授权')
        }
      }
      if (record.host) {
        await this.#egress.update(userId, domains, record.id).catch(() => undefined)
        await this.#egress.release(record.host).catch(() => undefined)
        await this.#runtime.close(userId, record.id).catch(() => undefined)
      }
      const test = await this.test(userId, view.id, record.taskId)
      await this.#runtime.close(userId, view.id).catch(() => undefined)
      await this.#destroyTask(record.taskId, userId)
      return {
        id: view.id,
        catalogId: record.catalogId ?? '',
        tools: record.tools.length,
        skills: skills.map((skill, index) => ({
          id: skill.id,
          title: record.tools[index]?.title ?? skill.id,
          line: skill.line,
          allowedTools: record.tools[index]?.allowedTools ?? [],
          translated: hasChinese(skill.line),
        })),
        error: test.error,
      }
    } catch (error) {
      await this.#destroyTask(record.taskId, userId)
      this.#catalog.softDeleteConnector(userId, id)
      this.#store.remove(userId, id)
      if (moved) await rm(path.join(this.#paths.home(userId), '.skills', id), { recursive: true, force: true }).catch(() => undefined)
      throw this.#wrap(error)
    }
  }

  async test(userId: string, id: string, taskId?: string): Promise<{ ok: boolean; tools: ConnectorTool[]; error: { category: ConnectorErrorCategory; message: string } | null }> {
    const row = this.#store.raw(userId, id)
    if (!row) throw new ConnectorError('not_installed', '没装这个连接器')
    const kind = row.kind as ConnectorKind
    const values = this.#store.secret(id).values
    const warnings: string[] = []
    try {
      if (kind === 'email') {
        const account = mailAccount(row, values)
        const client = await ImapClient.open(account)
        await client.listMailboxes()
        client.close()
      } else if (kind === 'skill') {
        // Skills have no connection; the install itself is the test.
      } else {
        const spec = { ...this.#specOf(row, values), warnings }
        const useTask = taskId ?? `cb-${randomBytes(6).toString('hex')}`
        await this.#runtime.close(userId, id).catch(() => undefined)
        const tools = await this.#runtime.tools(userId, id, useTask, spec, async (host) => {
          if (!this.#egress.has(host)) await this.#egress.hold(host, userId, parseJson<string[]>(String(row.declared_domains)), id)
        })
        if (tools.length !== parseJson<ConnectorTool[]>(String(row.tools_json)).length) {
          if (toolsHash(tools) !== row.tools_hash) this.#store.setStatus(id, 'update_available')
        }
      }
      this.#store.setTested(id)
      this.#store.setStatus(id, 'active')
      if (warnings.length > 0) this.#store.setStatus(id, 'error', { category: 'connect_failed', message: warnings.join('；').slice(0, 200) })
      return { ok: true, tools: parseJson<ConnectorTool[]>(String(row.tools_json)), error: null }
    } catch (error) {
      const wrapped = error instanceof UnauthorizedError ? new ConnectorError('oauth_expired', '授权过期，重新授权') : this.#wrap(error)
      this.#store.setStatus(id, 'error', { category: wrapped.category, message: wrapped.message.slice(0, 200) })
      return { ok: false, tools: [], error: { category: wrapped.category, message: wrapped.message } }
    }
  }

  async replaceSecret(userId: string, id: string, values: Record<string, string>): Promise<{ ok: boolean; error: { category: ConnectorErrorCategory; message: string } | null }> {
    const row = this.#store.raw(userId, id)
    if (!row) throw new ConnectorError('not_installed', '没装这个连接器')
    const merged = { ...this.#store.secret(id).values }
    for (const [key, value] of Object.entries(values)) if (value.trim() !== '') merged[key] = value.trim()
    const key = parseJson<string[]>(String(row.secret_keys_json))[0] ?? Object.keys(merged)[0] ?? ''
    this.#store.setSecret(id, { values: merged }, key ? hintFor({ values: { [key]: merged[key] ?? '' } }) : '')
    await this.#runtime.close(userId, id)
    return this.test(userId, id)
  }

  async disconnect(userId: string, id: string): Promise<boolean> {
    const row = this.#store.raw(userId, id)
    if (!row || row.source === 'builtin') return false
    this.#catalog.softDeleteConnector(userId, id)
    await this.#runtime.close(userId, id).catch(() => undefined)
    this.#oauth.remove(id, userId)
    if (row.kind === 'skill' && !id.includes('/') && id !== '.' && id !== '..') {
      await rm(path.join(this.#paths.home(userId), '.skills', id), { recursive: true, force: true })
    }
    return this.#store.remove(userId, id)
  }

  ensureBuiltin(userId: string): void {
    this.#store.ensureBuiltin(userId)
  }

  /** A task's sandbox is gone; drop its stdio MCP connections with it. */
  async releaseTask(taskId: string): Promise<void> {
    await this.#runtime.releaseTask(taskId)
  }

  async setEnabled(userId: string, id: string, enabled: boolean): Promise<ConnectorView> {
    const row = this.#store.raw(userId, id)
    if (!row) throw new ConnectorError('not_installed', '没装这个连接器')
    this.#store.setEnabled(id, enabled)
    await this.#runtime.close(userId, id)
    return this.#store.view(userId, id)!
  }

  async changeDomains(userId: string, id: string, domains: string[]): Promise<string[]> {
    const row = this.#store.raw(userId, id)
    if (!row) throw new ConnectorError('not_installed', '没装这个连接器')
    const clean = normalizeDomains(domains)
    this.#store.setDomains(id, clean)
    await this.#egress.update(userId, clean, id)
    await this.#runtime.close(userId, id)
    return clean
  }

  /** The live contract vs what was installed; empty lists when equal. */
  async diff(userId: string, id: string): Promise<{ toolsAdded: string[]; toolsRemoved: string[]; domains: string[] }> {
    const row = this.#store.raw(userId, id)
    if (!row) throw new ConnectorError('not_installed', '没装这个连接器')
    const stored = parseJson<ConnectorTool[]>(String(row.tools_json))
    const known = new Set(stored.map((tool) => tool.name))
    let live: ConnectorTool[] = []
    try {
      const tested = await this.test(userId, id)
      live = tested.tools
    } catch {
      live = stored
    }
    const names = new Set(live.map((tool) => tool.name))
    return {
      toolsAdded: live.filter((tool) => !known.has(tool.name)).map((tool) => tool.name),
      toolsRemoved: stored.filter((tool) => !names.has(tool.name)).map((tool) => tool.name),
      domains: this.#declared(row),
    }
  }

  /** Translate untranslated live tools of one connector; joins an in-flight run. */
  async localizeSkills(userId: string, connectorId: string): Promise<{ id: string; title: string; line: string; allowedTools: string[]; translated: boolean }[]> {
    const tools = parseJson<ConnectorTool[]>(String(this.#store.raw(userId, connectorId)?.tools_json ?? '[]'))
    const out: { id: string; title: string; line: string; allowedTools: string[]; translated: boolean }[] = []
    for (const entry of this.#catalog.entries(userId).filter((row) => row.connectorId === connectorId)) {
      const { line, translated } = await this.#localizeSkill(userId, entry.id)
      out.push({ id: entry.id, title: tools.find((tool) => tool.name === entry.toolName)?.title ?? entry.id, line, allowedTools: tools.find((tool) => tool.name === entry.toolName)?.allowedTools ?? [], translated })
    }
    return out
  }

  async #localizeSkill(userId: string, id: string): Promise<{ line: string; translated: boolean }> {
    const row: SkillCatalogRow | undefined = this.#catalog.byId(userId, id)
    if (!row) return { line: '', translated: false }
    if (row.translated_at !== null) return { line: row.line, translated: true }
    const localized = await localize({ config: this.#config, models: this.#models }, userId, `skill:${userId}:${id}`, { original: row.original })
    const zh = localized.description.zh
    if (zh) this.#catalog.setTranslation(userId, id, zh)
    return { line: zh ? cleanLine(zh, row.line) : row.line, translated: zh !== '' }
  }

  async update(userId: string, id: string): Promise<void> {
    const row = this.#store.raw(userId, id)
    if (!row) throw new ConnectorError('not_installed', '没装这个连接器')
    const kind = row.kind as ConnectorKind
    const values = this.#store.secret(id).values
    if (kind === 'email' || row.source === 'builtin') {
      this.#store.setStatus(id, 'active')
      return
    }
    if (kind === 'skill') {
      if (row.source === 'skill_zip') {
        this.#store.setStatus(id, 'active')
        return
      }
      const tools = parseJson<ConnectorTool[]>(String(row.tools_json))
      const hostDir = tools[0]?.dir?.replace(/^\/home\//, '')
      if (!hostDir?.startsWith('.skills/')) throw new ConnectorError('not_installed', '技能目录丢了')
      const connectorRoot = path.dirname(hostDir)
      if (connectorRoot === '.skills') throw new ConnectorError('not_installed', '技能目录丢了')
      const source = parseSkillSource(String(row.ref))
      const token = randomBytes(3).toString('hex')
      const tmp = path.join(this.#config.dataDir, 'connector-tmp', `${id}-${token}`)
      const target = path.join(this.#paths.home(userId), connectorRoot)
      const next = `${target}.${token}.new`
      const old = `${target}.${token}.old`
      try {
        const commit = await remoteHead(this.#config, source.url, source.commitRef)
        await cloneAt(this.#config, source.url, commit, tmp)
        await measureTree(tmp)
        const from = source.subpath ? path.join(tmp, source.subpath) : tmp
        const fromInfo = await lstat(from).catch(() => null)
        if (!fromInfo?.isDirectory() || !(await realWithin(tmp, from))) {
          throw new ConnectorError('no_skill', '技能目录不存在或跑出了仓库')
        }
        const skills = await readSkills(from)
        const licenses = new Set<string>()
        for (const skill of skills) licenses.add(await skillLicense(tmp, skill.dir, skill.license))
        await rm(next, { recursive: true, force: true })
        for (const skill of skills) await copySkill(skill, path.join(next, skill.name))
        await rm(old, { recursive: true, force: true })
        if (await lstat(target).then(() => true, () => false)) await rename(target, old)
        try {
          await rename(next, target)
        } catch (error) {
          await rename(old, target).catch(() => undefined)
          throw error
        }
        await rm(old, { recursive: true, force: true }).catch(() => undefined)
        const nextTools = skillTools(skills, `/home/.skills/${path.basename(connectorRoot)}`)
        this.#store.updateContract(id, {
          domains: this.#declared(row),
          env: parseJson<Record<string, string>>(String(row.env_json)),
          headers: {},
          tools: nextTools,
          version: commit,
          license: [...licenses].join('、'),
        })
        this.#catalog.refresh(id, userId, nextTools)
        for (const skill of this.#catalog.entries(userId).filter((entry) => entry.connectorId === id)) {
          void this.#localizeSkill(userId, skill.id).catch(() => undefined)
        }
      } catch (error) {
        throw this.#wrap(error)
      } finally {
        await rm(tmp, { recursive: true, force: true }).catch(() => undefined)
        await rm(next, { recursive: true, force: true }).catch(() => undefined)
      }
      return
    }

    const warnings: string[] = []
    const spec = { ...this.#specOf(row, values), warnings }
    const taskId = `cb-${randomBytes(6).toString('hex')}`
    try {
      await this.#runtime.close(userId, id).catch(() => undefined)
      const tools = await this.#runtime.tools(userId, id, taskId, spec, async (host) => {
        if (!this.#egress.has(host)) await this.#egress.hold(host, userId, parseJson<string[]>(String(row.declared_domains)), id)
      })
      this.#store.updateContract(id, {
        domains: this.#declared(row),
        env: parseJson<Record<string, string>>(String(row.env_json)),
        headers: parseJson<Record<string, string>>(String(row.headers_json)),
        args: parseJson<string[]>(String(row.args_json)),
        tools,
      })
      if (warnings.length > 0) this.#store.setStatus(id, 'error', { category: 'connect_failed', message: warnings.join('；').slice(0, 200) })
    } finally {
      await this.#destroyTask(taskId, userId)
    }
  }

  async callTool(userId: string, id: string, taskId: string, tool: string, args: Record<string, unknown>): Promise<unknown> {
    const row = this.#store.raw(userId, id)
    if (!row) throw new ConnectorError('not_installed', '没装这个连接器')
    const kind = row.kind as ConnectorKind
    const values = this.#store.secret(id).values
    if (kind === 'email') return this.#emailTool(row, values, tool, args)
    if (kind === 'skill') return this.#skillTool(row, tool, args)
    const spec = { ...this.#specOf(row, values), projectId: this.#projectOf(taskId) }
    return this.#runtime.call(userId, id, taskId, spec, tool, args, async (host) => {
      if (!this.#egress.has(host)) await this.#egress.hold(host, userId, parseJson<string[]>(String(row.declared_domains)), id)
    })
  }

  async #emailTool(row: Record<string, unknown>, values: Record<string, string>, tool: string, args: Record<string, unknown>): Promise<unknown> {
    const account = mailAccount(row, values)
    if (!(tool in EMAIL_TOOLS)) throw new ConnectorError('upstream_error', `邮箱没有工具 ${tool}`)
    try {
      if (tool === 'mail.folders') {
        const client = await ImapClient.open(account)
        try {
          return { folders: await client.listMailboxes() }
        } finally {
          client.close()
        }
      }
      if (tool === 'mail.list') {
        const client = await ImapClient.open(account)
        try {
          const mailbox = String(args.mailbox ?? 'INBOX')
          const limit = Math.min(Math.max(Number(args.limit ?? 20), 1), 50)
          const rows = await client.recent(mailbox, limit)
          return { mailbox, messages: rows.map((item) => ({ uid: item.uid, header: item.header })) }
        } finally {
          client.close()
        }
      }
      if (tool === 'mail.read') {
        const client = await ImapClient.open(account)
        try {
          const text = await client.read(String(args.mailbox ?? 'INBOX'), Number(args.uid))
          return { text: text.slice(0, 100_000) }
        } finally {
          client.close()
        }
      }
      await sendMail(account, { to: String(args.to), subject: String(args.subject), text: String(args.text) })
      return { sent: true }
    } catch (error) {
      throw this.#wrap(error)
    }
  }

  async #skillTool(row: Record<string, unknown>, tool: string, args: Record<string, unknown>): Promise<unknown> {
    const tools = parseJson<ConnectorTool[]>(String(row.tools_json))
    const found = tools.find((item) => item.name === tool)
    if (!found?.dir) throw new ConnectorError('upstream_error', `技能里没有 ${tool}`)
    if (row.source === 'builtin') {
      if (tool === 'read_help') return await readHelp(String(args.path ?? 'index.md'))
      return { skill: found.title, path: found.dir, content: HELP_SKILL }
    }
    const home = this.#paths.home(String(row.user_id))
    const file = await resolveRealWithin(path.join(home, '.skills'), `${found.dir.replace(/^\/home\/\.skills\//, '')}/SKILL.md`).catch((error: unknown) => {
      if (error instanceof PathEscapeError) throw new ConnectorError('tool_failed', '技能目录越界')
      throw new ConnectorError('not_installed', '技能正文不见了')
    })
    const info = await lstat(file).catch(() => null)
    if (!info?.isFile()) throw new ConnectorError('not_installed', '技能正文不见了')
    return { skill: found.title, path: found.dir, content: await readFile(file, 'utf8') }
  }

  async #destroyTask(taskId: string, userId: string): Promise<void> {
    await fetch(`${this.#config.execUrl}/destroy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(this.#config.execToken ? { 'x-sandbox-key': this.#config.execToken } : {}) },
      body: JSON.stringify({ taskId, userId }),
      signal: AbortSignal.timeout(20_000),
    }).catch(() => undefined)
  }

  previewRecord(userId: string, id: string): PreviewRecord | undefined {
    const record = this.#previews.get(id)
    return record?.userId === userId ? record : undefined
  }
}

function shQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

function catalogField(field: InstallField): CatalogField {
  return {
    key: field.key,
    label: field.label,
    hint: field.description,
    secret: field.secret,
    optional: !field.required,
    value: field.def,
  }
}

async function chmodTree(dir: string, mode: number): Promise<void> {
  await chmod(dir, mode).catch(() => undefined)
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    await chmod(full, mode).catch(() => undefined)
    if (entry.isDirectory() && entry.name !== 'node_modules') await chmodTree(full, mode)
  }
}

/** Fills known values and leaves unknown placeholders intact. */
function fillRef(template: string, values: Record<string, string>): string {
  return template.replace(/\$\{(\w+)\}/g, (raw, key: string) => values[key] ?? raw)
}

function validUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new ConnectorError('connect_failed', `地址不对：${raw}`)
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new ConnectorError('connect_failed', '地址要是 http(s)')
  return url.toString()
}

async function resolveVersion(pkg: string, wanted: string | undefined, config: ApiConfig): Promise<string> {
  if (wanted && /^\d+\.\d+\.\d+$/.test(wanted)) return wanted
  try {
    const response = await createEgressFetch({ allowed: CATALOG_HOSTS, httpsOnly: true, proxy: config.connectorProxy, allowPrivate: config.connectorAllowPrivate !== false })(`https://registry.npmjs.org/${pkg.replace('/', '%2f')}/latest`, { signal: AbortSignal.timeout(20_000) })
    if (!response.ok) throw new Error(String(response.status))
    const body = (await response.json()) as { version?: string }
    if (!body.version) throw new Error('no version')
    return body.version
  } catch (error) {
    throw new ConnectorError('connect_failed', `查不到 ${pkg} 的最新版本：${(error as Error).message}`)
  }
}

/** Installed package bin, preferring package.json over guessing. */
async function readBin(home: string, containerDir: string, pkg: string): Promise<string> {
  const local = path.join(home, containerDir.replace(/^\/home\//, ''), 'node_modules', pkg, 'package.json')
  const body = JSON.parse(await readFile(local, 'utf8')) as { bin?: string | Record<string, string> }
  const rel = typeof body.bin === 'string' ? body.bin : Object.values(body.bin ?? {})[0]
  if (!rel) throw new ConnectorError('upstream_error', '这个包没有可执行入口，不能当 MCP 服务')
  return `${containerDir}/node_modules/${pkg}/${rel.replace(/^\.\//, '')}`
}

async function writeBin(home: string, bin: string): Promise<void> {
  const dir = path.join(home, '.local', 'bin')
  await mkdir(dir, { recursive: true })
  const file = path.join(dir, bin)
  await writeFile(file, `#!/bin/sh\nexec "$HOME/.tools/node_modules/.bin/${bin}" "$@"\n`, { mode: 0o755 })
}

/** Directory defaults stay below the provider preset, so a stale 465 cannot hide a 587. */
export function mailValues(fields: CatalogField[], input: Record<string, string> | undefined, email = false): Record<string, string> {
  const preset = email ? emailPreset(String(input?.email ?? '')) : undefined
  const presetValues = preset ? { imapHost: preset.imapHost, imapPort: String(preset.imapPort), smtpHost: preset.smtpHost, smtpPort: String(preset.smtpPort), secure: '1' } as Record<string, string> : {}
  return Object.fromEntries(fields.map((field) => {
    const given = (input?.[field.key] ?? '').trim()
    const keepGiven = given !== '' && !(given === field.value && presetValues[field.key] !== undefined)
    return [field.key, keepGiven ? given : presetValues[field.key] || given || field.value || '']
  }))
}

function validateMail(env: Record<string, string>, values: Record<string, string>): void {
  const account = { ...env, ...values }
  for (const key of ['email', 'authCode', 'imapHost', 'smtpHost']) {
    if (!account[key]) throw new ConnectorError('connect_failed', `邮箱还差 ${key}`)
  }
}

export function mailAccount(row: Record<string, unknown>, values: Record<string, string>): MailAccount {
  const env = parseJson<Record<string, string>>(String(row.env_json))
  return {
    email: String(values.email ?? env.email ?? ''),
    username: String(values.username || env.username || values.email || ''),
    authCode: String(values.authCode ?? ''),
    imapHost: String(env.imapHost ?? ''),
    imapPort: Number(env.imapPort ?? 993),
    smtpHost: String(env.smtpHost ?? ''),
    smtpPort: Number(env.smtpPort ?? 465),
    secure: (env.secure ?? '1') !== '0',
  }
}

function parseJson<T>(text: string): T {
  try {
    return JSON.parse(text) as T
  } catch {
    return [] as unknown as T
  }
}

const EMPTY = { type: 'object', properties: {}, additionalProperties: false } as const

const EMAIL_TOOLS: Record<string, ConnectorTool> = {
  'mail.folders': { name: 'mail.folders', description: '列出邮箱里的文件夹。', readOnly: true, inputSchema: EMPTY },
  'mail.list': {
    name: 'mail.list',
    description: '列出某个文件夹最近的信件头（发件人、主题、日期）。',
    readOnly: true,
    inputSchema: { type: 'object', properties: { mailbox: { type: 'string', description: '文件夹，默认 INBOX' }, limit: { type: 'number', description: '封数，最多 50' } }, additionalProperties: false },
  },
  'mail.read': {
    name: 'mail.read',
    description: '读一封信的正文。',
    readOnly: true,
    inputSchema: { type: 'object', properties: { mailbox: { type: 'string', description: '文件夹，默认 INBOX' }, uid: { type: 'number', description: '信件 uid，来自 mail.list' } }, required: ['uid'], additionalProperties: false },
  },
  'mail.send': {
    name: 'mail.send',
    description: '发一封信。',
    inputSchema: { type: 'object', properties: { to: { type: 'string', description: '收件地址，多个用逗号分开' }, subject: { type: 'string', description: '主题' }, text: { type: 'string', description: '正文' } }, required: ['to', 'subject', 'text'], additionalProperties: false },
  },
}

export function emailTools(): ConnectorTool[] {
  return Object.values(EMAIL_TOOLS)
}

export { CATALOG }
