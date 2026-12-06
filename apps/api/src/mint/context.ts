import type { Db } from '../db.js'
import type { MintMedia } from '../gen/media.js'
import type { Credits } from './credits.js'
import type { Ledger } from './ledger.js'
import type { MintPipeline } from './pipeline.js'

/** Shared collaborators so order/shop helpers stay free functions. */
export interface MintContext {
  db: Db
  media: MintMedia
  /** Where staged uploads (`staging/<userId>/…`) live. */
  storageRoot: string
  credits: Credits
  ledger: Ledger
  pipeline: MintPipeline | undefined
  now(): number
  ensureUser(userId: string): void
  tx<T>(work: () => T): T
}
