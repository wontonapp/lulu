import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type { Db } from '../db.js'
import type { LedgerInput, LedgerRow } from './types.js'

const GENESIS = ''

/**
 * Signed, append-only provenance chain. The hash covers the canonical event
 * (sorted keys, including `prev_hash`), so changing anything invalidates every
 * later link. The private key never leaves the data directory (0600); exports
 * carry the public key and `verifyLedgerChain` runs fully offline.
 *
 * Call `append` inside the caller's transaction so the row and its credit
 * entries commit together.
 */
export class Ledger {
  readonly #db: Db
  #private: KeyObject | undefined
  #public: KeyObject | undefined
  readonly #keyFile: string

  constructor(db: Db, dataDir: string) {
    this.#db = db
    this.#keyFile = path.join(dataDir, 'mint-ledger.key')
  }

  #keys(): { private: KeyObject; public: KeyObject } {
    if (this.#private && this.#public) return { private: this.#private, public: this.#public }
    try {
      const stored = JSON.parse(readFileSync(this.#keyFile, 'utf8')) as { privateKey: string; publicKey: string }
      this.#private = createPrivateKey(stored.privateKey)
      this.#public = createPublicKey(stored.publicKey)
      return { private: this.#private, public: this.#public }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      const pair = generateKeyPairSync('ed25519')
      const stored = {
        privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }),
        publicKey: pair.publicKey.export({ type: 'spki', format: 'pem' }),
      }
      mkdirSync(path.dirname(this.#keyFile), { recursive: true })
      const temporary = `${this.#keyFile}.${process.pid}.tmp`
      writeFileSync(temporary, JSON.stringify(stored), { mode: 0o600 })
      renameSync(temporary, this.#keyFile)
      this.#private = pair.privateKey
      this.#public = pair.publicKey
      return { private: pair.privateKey, public: pair.publicKey }
    }
  }

  publicKeyPem(): string {
    return this.#keys().public.export({ type: 'spki', format: 'pem' }) as string
  }

  append(at: number, input: LedgerInput): LedgerRow {
    const last = this.#db.raw.prepare('SELECT seq, hash FROM ledger_events ORDER BY seq DESC LIMIT 1').get() as
      | { seq: number; hash: string }
      | undefined
    const seq = (last?.seq ?? 0) + 1
    const prevHash = last?.hash ?? GENESIS
    const canonical = canonicalEvent({
      seq,
      definition_id: input.definitionId ?? null,
      pet_id: input.petId ?? null,
      potion_id: input.potionId ?? null,
      type: input.type,
      from: input.from ?? null,
      to: input.to ?? null,
      credits: input.credits ?? 0,
      platform_fee: input.platformFee ?? 0,
      prev_hash: prevHash,
      created_at: at,
    })
    const hash = createHash('sha256').update(canonical).digest('hex')
    const signature = sign(null, Buffer.from(canonical), this.#keys().private).toString('base64')
    this.#db.raw
      .prepare(
        `INSERT INTO ledger_events
          (seq, definition_id, pet_id, potion_id, type, "from", "to", credits, platform_fee, prev_hash, hash, signature, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        seq,
        input.definitionId ?? null,
        input.petId ?? null,
        input.potionId ?? null,
        input.type,
        input.from ?? null,
        input.to ?? null,
        input.credits ?? 0,
        input.platformFee ?? 0,
        prevHash,
        hash,
        signature,
        at,
      )
    return {
      seq,
      definition_id: input.definitionId ?? null,
      pet_id: input.petId ?? null,
      potion_id: input.potionId ?? null,
      type: input.type,
      from: input.from ?? null,
      to: input.to ?? null,
      credits: input.credits ?? 0,
      platform_fee: input.platformFee ?? 0,
      prev_hash: prevHash,
      hash,
      signature,
      created_at: at,
    }
  }

  export(definitionId?: string): LedgerRow[] {
    const sql = definitionId
      ? 'SELECT * FROM ledger_events WHERE definition_id = ? ORDER BY seq'
      : 'SELECT * FROM ledger_events ORDER BY seq'
    return this.#db.raw.prepare(sql).all(...(definitionId ? [definitionId] : [])) as unknown as LedgerRow[]
  }
}

export interface VerifyResult {
  ok: boolean
  index?: number
  reason?: string
}

type Unsigned = Omit<LedgerRow, 'hash' | 'signature'>

/** Sorted-key JSON, the only thing that is hashed or signed. */
function canonicalEvent(event: Unsigned): string {
  const sorted: Record<string, unknown> = {}
  for (const key of Object.keys(event).sort()) sorted[key] = (event as unknown as Record<string, unknown>)[key]
  return JSON.stringify(sorted)
}

/**
 * Offline check. `complete` requires a gapless chain from genesis; filtered
 * exports pass false and still prove every event's hash, signature and order.
 */
export function verifyLedgerChain(events: LedgerRow[], publicKeyPem: string, options: { complete?: boolean } = {}): VerifyResult {
  const complete = options.complete ?? true
  const publicKey = createPublicKey(publicKeyPem)
  let previous: LedgerRow | undefined
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]!
    if (previous) {
      if (event.seq <= previous.seq) return { ok: false, index, reason: 'seq is not increasing' }
      if (complete && event.seq !== previous.seq + 1) return { ok: false, index, reason: 'seq gap' }
    } else if (complete && event.prev_hash !== GENESIS) {
      return { ok: false, index, reason: 'first event does not start the chain' }
    }
    if (complete) {
      const expected = previous?.hash ?? GENESIS
      if (event.prev_hash !== expected) return { ok: false, index, reason: 'prev_hash mismatch' }
    } else if (previous && event.prev_hash === previous.hash && event.seq !== previous.seq + 1) {
      return { ok: false, index, reason: 'linked event skips a seq' }
    }
    const { hash, signature, ...rest } = event
    const canonical = canonicalEvent(rest)
    const computed = createHash('sha256').update(canonical).digest('hex')
    if (computed !== hash) return { ok: false, index, reason: 'hash mismatch' }
    if (!verify(null, Buffer.from(canonical), publicKey, Buffer.from(signature, 'base64'))) {
      return { ok: false, index, reason: 'signature mismatch' }
    }
    previous = event
  }
  return { ok: true }
}
