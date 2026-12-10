import type { Db } from '../db.js'
import type { MintMedia } from '../gen/media.js'
import { HttpError } from '../tasks.js'
import { Credits, boundAccount, userAccount } from './credits.js'
import type { MintContext } from './context.js'
import { expireBountiesForMint } from '../bounties/service.js'
import { Ledger } from './ledger.js'
import { expireStale } from './orders.js'
import type { MintPipeline } from './pipeline.js'

export interface MintOptions {
  /** Tests move this; production uses the wall clock. */
  now?: () => number
  pipeline?: MintPipeline
}

export interface CreditView {
  tradable: number
  bound: number
  total: number
}

/** One connection, one transaction at a time: BEGIN IMMEDIATE covers readers. */
export class Mint implements MintContext {
  readonly db: Db
  readonly dataDir: string
  readonly media: MintMedia
  readonly storageRoot: string
  readonly credits: Credits
  readonly ledger: Ledger
  readonly pipeline: MintPipeline | undefined
  readonly #now: () => number

  constructor(input: { db: Db; dataDir: string; media: MintMedia; storageRoot: string; options?: MintOptions }) {
    this.db = input.db
    this.dataDir = input.dataDir
    this.media = input.media
    this.storageRoot = input.storageRoot
    this.credits = new Credits(input.db)
    this.ledger = new Ledger(input.db, input.dataDir)
    this.pipeline = input.options?.pipeline
    this.#now = input.options?.now ?? Date.now
  }

  now(): number {
    return this.#now()
  }

  #depth = 0

  tx<T>(work: () => T): T {
    if (this.#depth > 0) {
      this.#depth += 1
      try { return work() } finally { this.#depth -= 1 }
    }
    this.db.raw.exec('BEGIN IMMEDIATE')
    this.#depth = 1
    try {
      const result = work()
      this.db.raw.exec('COMMIT')
      return result
    } catch (error) {
      this.db.raw.exec('ROLLBACK')
      throw error
    } finally {
      this.#depth = 0
    }
  }

  ensureUser(userId: string): void {
    this.credits.ensure(userAccount(userId), userId, 'user')
    this.credits.ensure(boundAccount(userId), userId, 'user')
  }

  creditView(userId: string): CreditView {
    return {
      tradable: this.credits.userBalance(userId),
      bound: this.credits.boundBalance(userId),
      total: this.credits.totalBalance(userId),
    }
  }

  /** `who` is a user id or a username; grants land in the chosen account. */
  adminGrant(actorId: string, who: string, amount: number, tradable = true): CreditView & { userId: string; username: string } {
    if (!Number.isInteger(amount) || amount < 1) throw new HttpError(400, 'invalid_input', '额度要是正整数')
    const target = this.db.user(who) ?? this.db.userByUsername(who)
    if (!target) throw new HttpError(404, 'not_found', '用户不存在')
    const at = this.now()
    return this.tx(() => {
      this.ensureUser(target.id)
      this.credits.grantTo(target.id, amount, tradable ? 'tradable' : 'bound', 'grant', `admin:${actorId}`, at)
      return { ...this.creditView(target.id), userId: target.id, username: target.username }
    })
  }

  /** Called by the app's existing sweep interval. */
  sweep(): number {
    const at = this.now()
    return expireStale(this, at) + expireBountiesForMint(this, at)
  }

  /** No route yet; payments are out of scope. Always issuance money. */
  topup(userId: string, amount: number): void {
    if (!Number.isInteger(amount) || amount < 1) throw new HttpError(400, 'invalid_input', '额度要是正整数')
    const at = this.now()
    this.tx(() => {
      this.ensureUser(userId)
      this.credits.grant(userId, amount, 'topup', null, at)
    })
  }
}
