import { randomBytes } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

import type { OAuthClientProvider, OAuthDiscoveryState } from '@modelcontextprotocol/sdk/client/auth.js'
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'

import type { ConnectorCrypto } from './crypto.js'

interface OAuthData {
  clientInformation?: OAuthClientInformationMixed
  tokens?: OAuthTokens
  codeVerifier?: string
  discoveryState?: OAuthDiscoveryState
}

interface Row {
  connector_id: string
  user_id: string
  issuer: string | null
  resource: string | null
  client_id: string | null
  state: string | null
  session_id: string | null
  auth_url: string | null
  data: string
  flow_expires_at: number | null
}

export const FLOW_TTL_MS = 10 * 60_000

/** Encrypted OAuth state, one row per preview or installed connector. */
export class OAuthStore {
  readonly #db: DatabaseSync
  readonly #crypto: ConnectorCrypto

  constructor(db: DatabaseSync, crypto: ConnectorCrypto) {
    this.#db = db
    this.#crypto = crypto
  }

  getOwned(id: string, userId: string): (OAuthData & { row: Row }) | undefined {
    const found = this.get(id)
    return found?.row.user_id === userId ? found : undefined
  }

  /** Atomically takes an authorized preview; false when already used, expired or not this user's. */
  claim(id: string, userId: string, resource: string, now: number): boolean {
    const result = this.#db
      .prepare('UPDATE connector_oauth SET flow_expires_at = NULL WHERE connector_id = ? AND user_id = ? AND resource = ? AND flow_expires_at > ?')
      .run(id, userId, resource, now)
    return result.changes === 1
  }

  get(id: string): (OAuthData & { row: Row }) | undefined {
    const row = this.#db.prepare('SELECT * FROM connector_oauth WHERE connector_id = ?').get(id) as Row | undefined
    if (!row) return undefined
    return { ...(JSON.parse(this.#crypto.open(JSON.parse(row.data))) as OAuthData), row }
  }

  save(id: string, userId: string, change: Partial<OAuthData> & { issuer?: string | null; resource?: string | null; state?: string | null; sessionId?: string | null; authUrl?: string | null; flow?: number | null }): void {
    const current = this.get(id)
    const data: OAuthData = { ...(current ?? {}), ...change }
    const sealed = this.#crypto.seal(JSON.stringify(data), '')
    const issuer = change.issuer !== undefined ? change.issuer : current?.row.issuer ?? null
    const resource = change.resource !== undefined ? change.resource : current?.row.resource ?? null
    const clientId = data.clientInformation?.client_id ?? current?.row.client_id ?? null
    const state = change.state !== undefined ? change.state : current?.row.state ?? null
    const authUrl = change.authUrl !== undefined ? change.authUrl : current?.row.auth_url ?? null
    const sessionId = change.sessionId !== undefined ? change.sessionId : current?.row.session_id ?? null
    const flow = change.flow !== undefined ? change.flow : current?.row.flow_expires_at ?? null
    this.#db
      .prepare(
        `INSERT INTO connector_oauth (connector_id, user_id, issuer, resource, client_id, state, session_id, auth_url, data, flow_expires_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(connector_id) DO UPDATE SET issuer = excluded.issuer, resource = excluded.resource,
           client_id = excluded.client_id, state = excluded.state, session_id = excluded.session_id, auth_url = excluded.auth_url,
           data = excluded.data, flow_expires_at = excluded.flow_expires_at, updated_at = excluded.updated_at`,
      )
      .run(id, userId, issuer, resource, clientId, state, sessionId, authUrl, JSON.stringify(sealed), flow, Date.now())
  }

  byState(state: string): Row | undefined {
    return this.#db.prepare('SELECT * FROM connector_oauth WHERE state = ?').get(state) as Row | undefined
  }

  /** Takes a live state for this login session; the caller must match the issuer. */
  claimState(state: string, sessionId: string, issuer: string, now: number): Row | undefined {
    return this.#db
      .prepare('UPDATE connector_oauth SET state = NULL WHERE state = ? AND session_id = ? AND issuer = ? AND flow_expires_at > ? RETURNING *')
      .get(state, sessionId, issuer, now) as Row | undefined
  }

  /** A preview row becomes the installed connector's row. */
  adopt(from: string, to: string, userId: string): boolean {
    return this.#db
      .prepare('UPDATE connector_oauth SET connector_id = ?, state = NULL, flow_expires_at = NULL WHERE connector_id = ? AND user_id = ?')
      .run(to, from, userId).changes === 1
  }

  remove(id: string, userId?: string): void {
    if (userId === undefined) this.#db.prepare('DELETE FROM connector_oauth WHERE connector_id = ?').run(id)
    else this.#db.prepare('DELETE FROM connector_oauth WHERE connector_id = ? AND user_id = ?').run(id, userId)
  }

  sweep(now: number): void {
    this.#db.prepare('DELETE FROM connector_oauth WHERE flow_expires_at IS NOT NULL AND flow_expires_at < ?').run(now)
  }
}

/** The SDK drives discovery, PKCE and refresh; this only persists its state. */
export class OAuthProvider implements OAuthClientProvider {
  readonly #id: string
  readonly #userId: string
  readonly #origin: string
  readonly #store: OAuthStore

  constructor(id: string, userId: string, origin: string, store: OAuthStore) {
    this.#id = id
    this.#userId = userId
    this.#origin = origin.replace(/\/$/, '')
    this.#store = store
  }

  get redirectUrl(): string {
    return `${this.#origin}/api/connectors/oauth/callback`
  }

  get clientMetadataUrl(): string {
    return `${this.#origin}/api/connectors/oauth/client.json`
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: '噜噜',
      client_uri: this.#origin,
      redirect_uris: [this.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }
  }

  async state(): Promise<string> {
    const state = randomBytes(24).toString('hex')
    this.#store.save(this.#id, this.#userId, { state, flow: Date.now() + FLOW_TTL_MS })
    return state
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    return this.#store.get(this.#id)?.clientInformation
  }

  saveClientInformation(info: OAuthClientInformationMixed): void {
    this.#store.save(this.#id, this.#userId, { clientInformation: info })
  }

  tokens(): OAuthTokens | undefined {
    return this.#store.get(this.#id)?.tokens
  }

  saveTokens(tokens: OAuthTokens): void {
    this.#store.save(this.#id, this.#userId, { tokens, flow: null })
  }

  codeVerifier(): string {
    return this.#store.get(this.#id)?.codeVerifier ?? ''
  }

  saveCodeVerifier(verifier: string): void {
    this.#store.save(this.#id, this.#userId, { codeVerifier: verifier })
  }

  discoveryState(): OAuthDiscoveryState | undefined {
    return this.#store.get(this.#id)?.discoveryState
  }

  saveDiscoveryState(state: OAuthDiscoveryState): void {
    const issuer = state.authorizationServerMetadata?.issuer ?? state.authorizationServerUrl
    const expected = state.authorizationServerUrl.replace(/\/$/, '')
    if (issuer.replace(/\/$/, '') !== expected) {
      throw new Error(`授权服务器 issuer 和发现地址不一致：${issuer}`)
    }
    this.#store.save(this.#id, this.#userId, { discoveryState: state, issuer })
  }

  redirectToAuthorization(url: URL): void {
    this.#store.save(this.#id, this.#userId, { authUrl: url.toString(), flow: Date.now() + FLOW_TTL_MS })
  }

  invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): void {
    const current = this.#store.get(this.#id)
    if (!current) return
    if (scope === 'all') return this.#store.remove(this.#id, this.#userId)
    const change: Partial<OAuthData> = {}
    if (scope === 'client') change.clientInformation = undefined
    if (scope === 'tokens') change.tokens = undefined
    if (scope === 'verifier') change.codeVerifier = undefined
    if (scope === 'discovery') change.discoveryState = undefined
    this.#store.save(this.#id, this.#userId, change)
  }
}
