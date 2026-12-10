import { randomBytes, randomUUID } from 'node:crypto'

import type { Db, UserRow } from '../db.js'
import type { Defaults } from '../gen/defaults.js'
import { STARTER_CHARACTERS } from '../mint/constants.js'
import type { Mint } from '../mint/service.js'
import { hashPassword, toSessionUser, type SessionUser } from '../auth.js'

export const OFFICIAL_SYSTEM_KIND = 'official_lulu'
export const OFFICIAL_USERNAME = 'lulu-official'
export const OFFICIAL_DISPLAY_NAME = '噜噜官方'

const QUOTA = { maxConcurrentTasks: 32, maxStorageBytes: 1024 ** 4, maxCpu: 16, maxMemoryMb: 65_536 }

/**
 * The platform's public identity. It never signs in with a password a person
 * knows; admin actions run as the caller, official sessions run as this row.
 */
export function ensureCobuildOfficial(db: Db, defaults: Defaults, mint: Mint, withStarter = true): UserRow {
  const existing = db.raw.prepare('SELECT * FROM users WHERE system_kind = ?').get(OFFICIAL_SYSTEM_KIND) as unknown as UserRow | undefined
  if (existing) {
    const agent = db.ensureAgent(existing.id)
    if (agent.name !== OFFICIAL_DISPLAY_NAME) db.updateAgent(existing.id, { name: OFFICIAL_DISPLAY_NAME })
    return existing
  }
  const id = randomUUID()
  db.createUser({
    id,
    username: OFFICIAL_USERNAME,
    displayName: OFFICIAL_DISPLAY_NAME,
    passwordHash: hashPassword(randomBytes(18).toString('base64url')),
    role: 'member',
    quota: QUOTA,
  })
  db.raw.prepare('UPDATE users SET system_kind = ? WHERE id = ?').run(OFFICIAL_SYSTEM_KIND, id)
  const agent = db.ensureAgent(id)
  db.updateAgent(id, { name: OFFICIAL_DISPLAY_NAME })
  if (withStarter && agent.active_pet_id === null) {
    const starter = STARTER_CHARACTERS[0]
    try {
      defaults.pick(mint, id, starter)
    } catch {
      // Tests and a fresh install may not have the starter material yet.
    }
  }
  return db.user(id)!
}

export function officialSessionUser(db: Db): SessionUser {
  const row = db.raw.prepare('SELECT * FROM users WHERE system_kind = ?').get(OFFICIAL_SYSTEM_KIND) as unknown as UserRow | undefined
  if (!row) throw new Error('official lulu is not seeded')
  return toSessionUser(row)
}
