import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'

import { betterAuth } from 'better-auth'
import { fromNodeHeaders } from 'better-auth/node'
import { username } from 'better-auth/plugins'
import { jwt } from 'better-auth/plugins/jwt'

import type { ApiConfig, Quota } from './config.js'
import type { Db, UserRow } from './db.js'
import type { ModelService } from './models/service.js'
import type { Storage } from '@atelier/storage'

import { USERNAME_PATTERN } from '@cellar/shared'

/** Legacy session cookie; Better Auth uses `atelier.session_token`. */
export const SESSION_COOKIE = 'atelier_sid'
export const OPS_USER_ID = 'ops'
const GUEST_TTL_DAYS = 30

const SCRYPT_N = 16_384
const SCRYPT_R = 8
const SCRYPT_P = 1
const KEY_BYTES = 32

export type AuthServer = ReturnType<typeof buildBetterAuth>

export interface SessionUser {
  id: string
  username: string
  displayName: string
  role: 'admin' | 'member'
  quota: Quota
  /** Set only for platform accounts (the official lulu). */
  systemKind?: string
  /** Login session this identity came from; analytics groups events by it. */
  sessionId?: string
}

/** Ops API key presents as this synthetic admin; it owns nothing. */
export const OPS_USER: SessionUser = {
  id: OPS_USER_ID,
  username: 'ops',
  displayName: '运维',
  role: 'admin',
  quota: { maxConcurrentTasks: 0, maxStorageBytes: 0, maxCpu: 0, maxMemoryMb: 0 },
  sessionId: 'ops',
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16)
  const hash = scryptSync(password, salt, KEY_BYTES, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P })
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64url')}$${hash.toString('base64url')}`
}

/** Verifies the scrypt format above, including hashes written before Better Auth. */
export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, n, r, p, salt, hash] = stored.split('$')
  if (scheme !== 'scrypt' || !salt || !hash) return false
  const expected = Buffer.from(hash, 'base64url')
  const actual = scryptSync(password, Buffer.from(salt, 'base64url'), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  })
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

export function quotaOf(user: UserRow): Quota {
  try {
    return JSON.parse(user.quota) as Quota
  } catch {
    return { maxConcurrentTasks: 10, maxStorageBytes: 20 * 1024 ** 3, maxCpu: 4, maxMemoryMb: 4096 }
  }
}

/** A completed sign-in: the resolved user plus the cookies to set. */
export interface SignedIn {
  user: SessionUser
  cookies: string[]
}

export function toSessionUser(user: UserRow): SessionUser {
  return {
    id: user.id,
    username: user.username,
    displayName: user.display_name,
    role: user.role,
    ...(user.system_kind ? { systemKind: user.system_kind } : {}),
    quota: quotaOf(user),
  }
}

function presentedKey(headers: Record<string, string | string[] | undefined>): string | undefined {
  const header = headers['x-api-key']
  if (typeof header === 'string') return header
  const authorization = headers.authorization
  if (typeof authorization === 'string' && /^bearer\s+/i.test(authorization)) {
    return authorization.replace(/^bearer\s+/i, '').trim()
  }
  return undefined
}

export function isSecureRequest(headers: Record<string, string | string[] | undefined>): boolean {
  const proto = headers['x-forwarded-proto']
  const value = Array.isArray(proto) ? proto[0] : proto
  return String(value ?? '').split(',')[0]?.trim() === 'https'
}

/** Ops key plus Better Auth sessions; also purges dead guest rows. */
export class Accounts {
  readonly #db: Db
  readonly #config: ApiConfig
  readonly #apiKey: string
  #storage: Storage | undefined
  readonly #models: ModelService | undefined
  readonly auth: AuthServer
  readonly hostAuth: AuthServer

  constructor(options: { db: Db; config: ApiConfig; apiKey: string; sessionSecret: string; sessionTtlSeconds: number; models?: ModelService }) {
    this.#db = options.db
    this.#config = options.config
    this.#apiKey = options.apiKey
    this.#models = options.models
    this.auth = buildBetterAuth(options.db, options.config, options.sessionSecret)
    this.hostAuth = buildBetterAuth(options.db, options.config, options.sessionSecret, true)
    this.backfill()
  }

  setRuntime(storage: Storage): void {
    this.#storage = storage
  }

  /** HTTPS traffic uses the __Host- cookie names; everything else the plain ones. */
  #server(headers: Record<string, string | string[] | undefined>): AuthServer {
    return isSecureRequest(headers) ? this.hostAuth : this.auth
  }

  handler(request: Request): Promise<Response> {
    return isSecureRequest({ 'x-forwarded-proto': request.headers.get('x-forwarded-proto') ?? '' })
      ? this.hostAuth.handler(request)
      : this.auth.handler(request)
  }

  /** Better Auth session id for ticket binding (null for ops/legacy). */
  async sessionId(headers: Record<string, string | string[] | undefined>): Promise<string | null> {
    const result = await this.#server(headers).api
      .getSession({ headers: fromNodeHeaders(headers) })
      .catch(() => null)
    return result?.session?.id ?? null
  }

  /** Public key set for app-side verification. */
  jwks(): Promise<{ keys: Array<Record<string, unknown>> }> {
    return this.auth.api.getJwks() as Promise<{ keys: Array<Record<string, unknown>> }>
  }

  /**
   * Short-lived identity token for one registered official app. The plugin
   * signs with Ed25519 and its own key ring; the audience is per app so a
   * token for one app cannot be replayed at another.
   */
  async signAppToken(input: { user: SessionUser; audience: string; theme: 'light' | 'dark'; locale: string; picture: string | null }): Promise<{ token: string; expiresAt: string }> {
    const now = Math.floor(Date.now() / 1000)
    const { token } = await this.auth.api.signJWT({
      body: {
        payload: {
          sub: input.user.id,
          name: input.user.displayName,
          ...(input.picture ? { picture: input.picture } : {}),
          locale: input.locale,
          theme: input.theme,
          iat: now,
          // A numeric plugin expirationTime is used as the claim verbatim, so
          // the absolute value goes in the payload.
          exp: now + this.#config.appTokenTtlSeconds,
          jti: crypto.randomUUID(),
        },
        overrideOptions: {
          jwt: { issuer: this.#config.appTokenIssuer, audience: input.audience, expirationTime: this.#config.appTokenTtlSeconds },
        },
      },
    })
    return { token, expiresAt: new Date((now + this.#config.appTokenTtlSeconds) * 1000).toISOString() }
  }

  /** True only for a signed-in browser session, not ops key or legacy cookie. */
  async browserUser(headers: Record<string, string | string[] | undefined>): Promise<SessionUser | null> {
    if (presentedKey(headers) !== undefined) return null
    const session = await this.#session(headers)
    if (!session) return null
    const row = this.#db.user(session.user.id)
    return row && row.disabled === 0 && row.is_anonymous === 0 ? toSessionUser(row) : null
  }

  async #session(headers: Record<string, string | string[] | undefined>) {
    const result = await this.#server(headers).api
      .getSession({ headers: fromNodeHeaders(headers), returnHeaders: true })
      .catch(() => null)
    return result?.response?.user ? { user: result.response.user, cookies: result.headers.getSetCookie(), sessionId: result.response.session?.id } : null
  }

  /** Ops key first, then a Better Auth session. */
  async resolve(headers: Record<string, string | string[] | undefined>): Promise<{ user: SessionUser | null; cookies?: string[] }> {
    const key = presentedKey(headers)
    if (key !== undefined && key === this.#apiKey) return { user: OPS_USER }

    const session = await this.#session(headers)
    if (!session) return { user: null }
    const row = this.#db.user(session.user.id)
    return row && row.disabled === 0 && row.is_anonymous === 0 ? { user: { ...toSessionUser(row), sessionId: session.sessionId }, cookies: session.cookies } : { user: null }
  }

  async login(headers: Record<string, string | string[] | undefined>, username: string, password: string) {
    const result = await this.#server(headers).api.signInUsername({
      body: { username, password },
      headers: fromNodeHeaders(headers),
      returnHeaders: true,
    })
    const stored = this.#db.user(result.response.user.id)
    if (stored?.disabled === 1) {
      this.#db.deleteUserSessions(stored.id)
      throw Object.assign(new Error('account disabled'), { statusCode: 401, body: { code: 'ACCOUNT_DISABLED', message: '账号已停用' } })
    }
    // Guest rows stay in the database but can no longer sign in.
    if (stored?.is_anonymous === 1) {
      this.#db.deleteUserSessions(stored.id)
      throw Object.assign(new Error('guest account'), { statusCode: 401 })
    }
    return this.#finish(result, result.response.user.id)
  }

  async register(
    headers: Record<string, string | string[] | undefined>,
    input: { username: string; password: string; displayName?: string },
  ) {
    const result = await this.#server(headers).api.signUpEmail({
      body: {
        email: `${input.username}@atelier.local`,
        name: input.displayName ?? input.username,
        username: input.username,
        displayUsername: input.displayName ?? input.username,
        password: input.password,
      },
      headers: fromNodeHeaders(headers),
      returnHeaders: true,
    })
    return this.#finish(result, result.response.user.id)
  }

  #finish(result: { headers: Headers }, userId: string): { user: SessionUser; cookies: string[] } {
    const stored = this.#db.user(userId)
    if (!stored) throw new Error(`user ${userId} vanished during sign-in`)
    return { user: toSessionUser(stored), cookies: result.headers.getSetCookie() }
  }

  async logout(headers: Record<string, string | string[] | undefined>): Promise<string[]> {
    const result = await this.#server(headers).api
      .signOut({ headers: fromNodeHeaders(headers), returnHeaders: true })
      .catch(() => null)
    return result?.headers.getSetCookie() ?? []
  }

  async changePassword(headers: Record<string, string | string[] | undefined>, userId: string, current: string, next: string): Promise<void> {
    const row = this.#db.user(userId)
    // Registration writes the hash to the credential account, not users.password_hash.
    const stored = row?.password_hash || this.#db.credentialPassword(userId)
    if (!stored || !verifyPassword(current, stored)) throw Object.assign(new Error('currentPassword is wrong'), { statusCode: 400 })
    const sessionId = await this.sessionId(headers)
    this.setPassword(userId, next, sessionId ?? undefined)
  }

  /**
   * Every password change ends the account's sessions. `keepSessionId` is the
   * device that typed the new password, so it stays signed in.
   */
  setPassword(userId: string, password: string, keepSessionId?: string): void {
    this.#db.setPassword(userId, hashPassword(password))
    this.#db.deleteUserSessions(userId, keepSessionId)
  }

  /** Admin reset: no old password needed, all sessions end. */
  resetPassword(userId: string): string {
    const password = randomBytes(12).toString('base64url')
    this.#db.setPassword(userId, hashPassword(password))
    this.#db.deleteUserSessions(userId)
    return password
  }

  keyMatches(candidate: string | undefined): boolean {
    return candidate !== undefined && candidate === this.#apiKey
  }

  /** Rows written before Better Auth existed get an email and an account row. */
  backfill(): void {
    for (const user of this.#db.listUsers()) {
      const email = `${user.username}@atelier.local`
      if (!user.email) this.#db.raw.prepare('UPDATE users SET email = ? WHERE id = ?').run(email, user.id)
      if (!user.display_username) this.#db.raw.prepare('UPDATE users SET display_username = ? WHERE id = ?').run(user.username, user.id)
      if (user.password_hash && !this.#db.credentialAccount(user.id)) {
        this.#db.createCredentialAccount(user.id, user.password_hash)
      }
    }
  }

  /** Creates the first admin from the password file when the DB has none. */
  bootstrapAdmin(options: { passwordFile?: string; quota: Quota; username?: string }): void {
    if (this.#db.adminCount() > 0) return
    const name = options.username ?? 'admin'
    const existing = this.#db.userByUsername(name)
    if (existing) {
      this.#db.updateUser(existing.id, { role: 'admin', quota: options.quota })
      return
    }

    let password: string
    if (options.passwordFile) {
      try {
        password = readFileSync(options.passwordFile, 'utf8').trim()
      } catch {
        throw new Error(`ATELIER_ADMIN_PASSWORD_FILE is not readable: ${options.passwordFile}`)
      }
      if (password.length < 8) throw new Error('admin password in the file is shorter than 8 characters')
    } else {
      password = randomBytes(12).toString('base64url')
      console.warn(`[atelier] no admin password file; generated admin password: ${password}`)
    }

    const now = new Date().toISOString()
    const id = crypto.randomUUID()
    this.#db.createUser({
      id,
      username: name,
      displayName: '管理员',
      passwordHash: hashPassword(password),
      role: 'admin',
      quota: options.quota,
    })
    this.#db.raw.prepare('UPDATE users SET email_verified = 1, created_at_iso = ?, updated_at_iso = ? WHERE id = ?').run(now, now, id)
  }

  /** Deletes guests nobody can reach anymore and everything they own. */
  async purgeStaleGuests(now = Date.now()): Promise<number> {
    const cutoff = new Date(now - GUEST_TTL_DAYS * 86_400_000).toISOString()
    const ids = this.#db.staleGuests(cutoff)
    for (const id of ids) {
      const tasks = this.#db.allTasks({ userId: id, viewerId: id, limit: 10_000 })
      for (const task of tasks) {
        await rm(this.#storage?.deliverable(task.id) ?? path.join(this.#config.storageRoot, 'deliverables', task.id), {
          recursive: true,
          force: true,
        })
      }
      for (const project of this.#db.projectsOwned(id)) {
        await rm(path.join(this.#config.storageRoot, 'projects', project.id), { recursive: true, force: true })
      }
      await this.#storage?.removeUser(id)
      await rm(path.join(this.#config.storageRoot, 'staging', id), { recursive: true, force: true })
      await this.#models?.purgeUser(id)
      this.#db.deleteUser(id)
    }
    return ids.length
  }
}

/**
 * Two instances share the DB and the secret. The host one names every cookie
 * with the `__Host-` prefix and marks it Secure, so a page on another zone
 * host (or a published preview) can never plant or overwrite the session; the
 * plain one keeps http/IP working. `useSecureCookies` stays false on purpose:
 * it would add `__Secure-` on top of our names.
 */
function buildBetterAuth(db: Db, config: ApiConfig, legacySecret: string, host = false) {
  const hostCookie = (name: string) => ({ name: `__Host-atelier.${name}`, attributes: { secure: true } })
  return betterAuth({
    appName: 'Atelier',
    database: db.raw,
    secret: createHash('sha256').update(`better-auth\n${legacySecret}`).digest('base64url'),
    basePath: '/api/auth',
    baseURL: config.appPublicOrigin || config.appOrigins[0] || 'http://127.0.0.1:3020',
    // Static app origins only; echoing the request's own Origin would let a
    // preview origin pass Better Auth's checks by claiming itself.
    trustedOrigins: [...config.appOrigins, config.appPublicOrigin].filter(Boolean),
    session: {
      modelName: 'ba_session',
      fields: {
        userId: 'user_id',
        expiresAt: 'expires_at',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
        ipAddress: 'ip_address',
        userAgent: 'user_agent',
      },
      expiresIn: 30 * 86_400,
      updateAge: 86_400,
      cookieCache: { enabled: false },
    },
    account: {
      modelName: 'ba_account',
      fields: {
        accountId: 'account_id',
        providerId: 'provider_id',
        userId: 'user_id',
        accessToken: 'access_token',
        refreshToken: 'refresh_token',
        idToken: 'id_token',
        accessTokenExpiresAt: 'access_token_expires_at',
        refreshTokenExpiresAt: 'refresh_token_expires_at',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
    },
    verification: {
      modelName: 'ba_verification',
      fields: {
        expiresAt: 'expires_at',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
    },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      autoSignIn: true,
      password: {
        hash: async (password) => hashPassword(password),
        verify: async ({ hash, password }) => verifyPassword(password, hash),
      },
    },
    user: {
      modelName: 'users',
      fields: {
        name: 'display_name',
        email: 'email',
        emailVerified: 'email_verified',
        image: 'image',
        createdAt: 'created_at_iso',
        updatedAt: 'updated_at_iso',
      },
      additionalFields: {
        passwordHash: { type: 'string', required: true, defaultValue: '', input: false, returned: false, fieldName: 'password_hash' },
        createdAtEpoch: { type: 'number', required: true, defaultValue: 0, input: false, fieldName: 'created_at' },
        role: { type: 'string', required: true, defaultValue: 'member', input: false },
        quota: { type: 'string', required: true, defaultValue: JSON.stringify(config.defaultQuota), input: false },
        disabled: { type: 'number', required: true, defaultValue: 0, input: false },
      },
      changeEmail: { enabled: false },
    },
    plugins: [
      username({
        minUsernameLength: 3,
        maxUsernameLength: 40,
        usernameValidator: (value) => USERNAME_PATTERN.test(value.toLowerCase()),
        schema: { user: { fields: { username: 'username', displayUsername: 'display_username' } } },
      }),
      // App tokens: the plugin owns the Ed25519 key ring (stored in ba_jwks),
      // rotates keys every 30 days and keeps expired public keys for 2 days.
      jwt({
        jwks: {
          keyPairConfig: { alg: 'EdDSA', crv: 'Ed25519' },
          rotationInterval: 30 * 86_400,
          gracePeriod: 2 * 86_400,
          jwksPath: '/.well-known/jwks.json',
        },
        jwt: {
          issuer: config.appTokenIssuer,
          expirationTime: config.appTokenTtlSeconds,
        },
        // Nothing reads a session JWT header; tokens are minted on demand.
        disableSettingJwtHeader: true,
        schema: {
          jwks: {
            modelName: 'ba_jwks',
            fields: {
              publicKey: 'public_key',
              privateKey: 'private_key',
              createdAt: 'created_at',
              expiresAt: 'expires_at',
            },
          },
        },
      }),
    ],
    databaseHooks: {
      user: {
        create: {
          // Better Auth leaves the epoch column at 0; the admin list sorts by it.
          before: async (user) => ({ data: { ...user, createdAtEpoch: Date.now() } }),
        },
      },
    },
    rateLimit: {
      enabled: true,
      window: 60,
      max: 10,
      customRules: { '/get-session': { window: 60, max: 120 } },
    },
    advanced: {
      // nginx overwrites this with $remote_addr (the proxy-protocol visitor).
      ipAddress: { ipAddressHeaders: ['x-real-ip'] },
      cookiePrefix: 'atelier',
      useSecureCookies: false,
      ...(host
        ? {
            cookies: {
              session_token: hostCookie('session_token'),
              session_data: hostCookie('session_data'),
              account_data: hostCookie('account_data'),
              dont_remember: hostCookie('dont_remember'),
            },
          }
        : {}),
      defaultCookieAttributes: { sameSite: 'lax', httpOnly: true, path: '/' },
      database: { generateId: () => crypto.randomUUID() },
    },
    onAPIError: {
      onError: (error) => console.error('[auth]', error),
    },
  })
}
