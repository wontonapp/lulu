import { randomUUID } from 'node:crypto'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { settleOrphans } from '../src/mint/recover.js'
import { insertItem } from '../src/mint/items.js'
import type { MintMedia } from '../src/gen/media.js'
import { admin, cleanup, fakeAgent, harness, user, userIdOf } from './mint-helpers.js'

vi.setConfig({ testTimeout: 60_000 })

afterEach(cleanup)

describe('returning a potion', () => {
  it('clears the use marks so the unused row stays valid', async () => {
    const built = await harness({ agent: fakeAgent() })
    const adminCookie = await admin(built)
    const owner = await user(built, adminCookie, 'owner')
    const ownerId = await userIdOf(built, 'owner')
    const item = insertItem(built.db, {
      id: 'ZING-T-930001',
      kind: 'transform',
      creatorId: ownerId,
      manifest: { name: '雾', actions: [{ name: 'a', durationSec: 3, motion: 'm' }] } as never,
      contentHash: 'h',
      embedding: null,
      clips: [],
      showcasePet: null,
      at: Date.now(),
      editionSize: null,
    })
    const pet = randomUUID()
    built.db.raw
      .prepare("INSERT INTO pets (id, owner_id, character_id, name, via, status, created_at) VALUES (?, ?, ?, 'p', 'gift', 'active', ?)")
      .run(pet, ownerId, item.id, Date.now())
    const potion = randomUUID()
    // A ride on a running reuse: the potion is generating and already names its pet.
    built.db.raw
      .prepare("INSERT INTO potions (id, transform_id, holder_id, via, status, used_on_pet, created_at) VALUES (?, ?, ?, 'gift', 'generating', ?, ?)")
      .run(potion, item.id, ownerId, pet, Date.now())
    built.db.raw
      .prepare("INSERT INTO clip_reuse (id, character_id, transform_id, status, source, potion_id, clips, created_at) VALUES (?, ?, ?, 'generating', 'drink', ?, '[]', ?)")
      .run('reuse-1', item.id, item.id, potion, Date.now())

    settleOrphans(built.mint, { file: () => undefined, forget: () => undefined } as unknown as MintMedia)

    const row = built.db.raw.prepare('SELECT status, used_on_pet, used_at FROM potions WHERE id = ?').get(potion) as {
      status: string
      used_on_pet: string | null
      used_at: number | null
    }
    expect(row).toEqual({ status: 'unused', used_on_pet: null, used_at: null })
  })
})
