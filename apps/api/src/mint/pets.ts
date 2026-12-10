import { randomUUID } from 'node:crypto'

import type { Db } from '../db.js'
import { HttpError } from '../tasks.js'
import type { MintContext } from './context.js'
import { hasItemFile, itemById, parseManifest, PORTRAIT_ALPHA_SMALL } from './items.js'
import { alphaNames, alphaPortrait, mediaUrl, PORTRAIT, viewClips } from './media.js'
import type { ClipReuseRow, ItemRow, MintFile, PetRow, PotionRow } from './types.js'
import { CHARACTER_STATES } from './constants.js'


/** The item's own portrait, preferring the transparent rendition when declared. */
function portraitUrls(item: ItemRow, db?: Db): { url: string | null; small?: string; fallback?: string; portraitAlpha?: { png: string; webp: string }; transparentPortrait?: boolean } {
  const portrait = (JSON.parse(item.clips) as { portrait?: { url?: string; fileId?: string; smallUrl?: string } }[])[0]?.portrait
  const url = (portrait?.fileId ? portrait.url : undefined) ?? mediaUrl('items', item.id, PORTRAIT)
  const alpha = item.kind === 'character' ? alphaPortrait(parseManifest(item) as unknown as Record<string, unknown>) : undefined
  if (!alpha) return { url, ...(portrait?.smallUrl ? { small: portrait.smallUrl } : {}) }
  return {
    url: mediaUrl('items', item.id, alpha.webp),
    ...(db && hasItemFile(db, item.id, PORTRAIT_ALPHA_SMALL) ? { small: mediaUrl('items', item.id, PORTRAIT_ALPHA_SMALL) } : {}),
    fallback: url,
    portraitAlpha: { png: mediaUrl('items', item.id, alpha.png), webp: mediaUrl('items', item.id, alpha.webp) },
    transparentPortrait: true,
  }
}

export function petsOf(db: Db, userId: string): PetRow[] {
  return db.raw.prepare('SELECT * FROM pets WHERE owner_id = ? ORDER BY created_at DESC').all(userId) as unknown as PetRow[]
}

export function potionsOf(db: Db, userId: string): PotionRow[] {
  return db.raw.prepare('SELECT * FROM potions WHERE holder_id = ? ORDER BY created_at DESC').all(userId) as unknown as PotionRow[]
}

export function petById(db: Db, id: string): PetRow {
  const pet = db.raw.prepare('SELECT * FROM pets WHERE id = ?').get(id) as unknown as PetRow | undefined
  if (!pet) throw new HttpError(404, 'not_found', '噜噜不存在')
  return pet
}

export function potionById(db: Db, id: string): PotionRow {
  const potion = db.raw.prepare('SELECT * FROM potions WHERE id = ?').get(id) as unknown as PotionRow | undefined
  if (!potion) throw new HttpError(404, 'not_found', '药水不存在')
  return potion
}

/** A potion card shows what the transform looks like; generation is the latest attempt. */
export function viewPotion(db: Db, potion: PotionRow): Record<string, unknown> {
  const transform = itemById(db, potion.transform_id)
  const attempt = db.raw
    .prepare('SELECT id, state, error_category, error, created_at, finished_at FROM mint_attempts WHERE potion_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(potion.id) as unknown as { id: string; state: string; error_category: string | null; error: string | null; created_at: number; finished_at: number | null } | undefined
  const jobs = attempt
    ? (db.raw
        .prepare('SELECT action_name, state, progress, eta_seconds, error FROM gen_jobs WHERE attempt_id = ? ORDER BY action_index')
        .all(attempt.id) as unknown as { action_name: string; state: string; progress: number; eta_seconds: number | null; error: string | null }[])
    : []
  return {
    id: potion.id,
    transformId: potion.transform_id,
    holderId: potion.holder_id,
    via: potion.via,
    paidBy: potion.paid_by,
    source: potion.source,
    status: potion.status,
    usedOnPet: potion.used_on_pet,
    usedAt: potion.used_at === null ? null : new Date(potion.used_at).toISOString(),
    createdAt: new Date(potion.created_at).toISOString(),
    generation: attempt
      ? {
          state: attempt.state,
          error: attempt.error,
          category: attempt.error_category,
          startedAt: new Date(attempt.created_at).toISOString(),
          finishedAt: attempt.finished_at === null ? null : new Date(attempt.finished_at).toISOString(),
          jobs: jobs.map((job) => ({ action: job.action_name, state: job.state, progress: job.progress, etaSeconds: job.eta_seconds, error: job.error })),
        }
      : null,
    ...(transform
      ? {
          transform: {
            id: transform.id,
            name: parseManifest(transform).name,
            ...(() => {
              const own = portraitUrls(transform, db)
              return { portrait: own.url, ...(own.small ? { portraitSmall: own.small } : {}), ...(own.fallback ? { portraitFallback: own.fallback } : {}), ...(own.portraitAlpha ? { portraitAlpha: own.portraitAlpha } : {}), ...(own.transparentPortrait ? { transparentPortrait: true } : {}) }
            })(),
            clips: viewClips('items', transform.id, JSON.parse(transform.clips), alphaNames(parseManifest(transform) as unknown as Record<string, unknown>)),
          },
        }
      : {}),
  }
}

export function viewPet(db: Db, pet: PetRow): Record<string, unknown> {
  const character = itemById(db, pet.character_id)
  const characterPortrait = character ? portraitUrls(character, db).url : null
  const rows = db.raw.prepare('SELECT t.*, r.character_id AS reuse_character FROM pet_transforms t LEFT JOIN clip_reuse r ON r.id = t.reuse_id WHERE t.pet_id = ? ORDER BY t.created_at').all(pet.id) as unknown as {
    id: string
    transform_id: string
    clips: string
    reuse_character: string | null
  }[]
  const unlocked = rows.flatMap((row) => {
    const transform = itemById(db, row.transform_id)
    if (!transform) return []
    const own = portraitUrls(transform, db)
    // A shared official clip has no pet-scoped cover; the drinker's own head stands in.
    return [{
      id: row.id,
      transformId: row.transform_id,
      name: parseManifest(transform).name,
      portrait: own.url,
      ...(own.small ? { portraitSmall: own.small } : {}),
      ...(own.fallback ? { portraitFallback: own.fallback } : {}),
      ...(own.portraitAlpha ? { portraitAlpha: own.portraitAlpha } : {}),
      ...(own.transparentPortrait ? { transparentPortrait: true } : {}),
      clips: viewClips('pets', pet.id, JSON.parse(row.clips))
        .map(({ posterFallback, ...clip }) => posterFallback || (row.reuse_character !== null && row.reuse_character !== pet.character_id) ? { ...clip, poster: characterPortrait ?? own.url ?? '' } : clip),
    }]
  })
  return {
    id: pet.id,
    ownerId: pet.owner_id,
    characterId: pet.character_id,
    name: pet.name,
    via: pet.via,
    paidBy: pet.paid_by,
    source: pet.source,
    status: pet.status,
    createdAt: new Date(pet.created_at).toISOString(),
    character: character
      ? {
          id: character.id,
          name: parseManifest(character).name,
        }
      : null,
    ...(() => {
      const own = character ? portraitUrls(character, db) : { url: null }
      return { portrait: own.url, ...(own.small ? { portraitSmall: own.small } : {}), ...(own.fallback ? { portraitFallback: own.fallback } : {}), ...(own.portraitAlpha ? { portraitAlpha: own.portraitAlpha } : {}), ...(own.transparentPortrait ? { transparentPortrait: true } : {}) }
    })(),
    clips: character ? viewClips('items', character.id, JSON.parse(character.clips), alphaNames(parseManifest(character) as unknown as Record<string, unknown>)) : [],
    unlocked,
  }
}

export function checkPotionUse(db: Db, userId: string, potionId: string, petId: string): { potion: PotionRow; pet: PetRow; transform: ItemRow } {
  const potion = potionById(db, potionId)
  if (potion.holder_id !== userId) throw new HttpError(403, 'not_owner', '这瓶不是你的')
  if (potion.status !== 'unused') throw new HttpError(409, 'conflict', '这瓶已经不能喝了')
  const transform = itemById(db, potion.transform_id)
  if (!transform) throw new HttpError(404, 'not_found', '变身不存在')
  if (transform.status === 'frozen') throw new HttpError(409, 'frozen', '变身被冻结了')
  const pet = petById(db, petId)
  if (pet.owner_id !== userId) throw new HttpError(403, 'not_owner', '噜噜不是你的')
  if (pet.status !== 'active') throw new HttpError(409, 'frozen', '噜噜被冻结了')
  return { potion, pet, transform }
}


/**
 * Official clips are seeded on the gray cat and acted out by one plush head, so
 * they serve every platform character. A clip minted on a user character keeps
 * the exact character key.
 */
export const SHARED_REUSE_CHARACTER = 'cat'

export function findReuse(db: Db, characterId: string, transformId: string, shared: boolean): ClipReuseRow | undefined {
  const exact = db.raw
    .prepare("SELECT * FROM clip_reuse WHERE character_id = ? AND transform_id = ? AND status IN ('ready', 'generating') ORDER BY created_at DESC LIMIT 1")
    .get(characterId, transformId) as unknown as ClipReuseRow | undefined
  if (exact || !shared) return exact
  return db.raw
    .prepare("SELECT * FROM clip_reuse WHERE character_id = ? AND transform_id = ? AND status IN ('ready', 'generating') ORDER BY created_at DESC LIMIT 1")
    .get(SHARED_REUSE_CHARACTER, transformId) as unknown as ClipReuseRow | undefined
}

/** Claim a potion and hang its pet on an existing clip (or its running job). */
export function attachReuse(ctx: MintContext, pet: PetRow, potion: PotionRow, transform: ItemRow, reuse: ClipReuseRow): void {
  ctx.tx(() => {
    const ready = reuse.status === 'ready'
    // A ride on a running job is not a drink yet: the potion stays `generating`
    // and the ledger waits for the clip, so a failed render gives it back.
    const claimed = ctx.db.raw
      .prepare('UPDATE potions SET status = ?, used_on_pet = ?, used_at = ? WHERE id = ? AND status = ?')
      .run(ready ? 'used' : 'generating', pet.id, ready ? ctx.now() : null, potion.id, 'unused')
    if (claimed.changes === 0) throw new HttpError(409, 'conflict', '这瓶已经不能喝了')
    ctx.db.raw
      .prepare('INSERT INTO pet_transforms (id, pet_id, transform_id, potion_id, clips, public, reuse_id, created_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)')
      .run(
        randomUUID(),
        pet.id,
        transform.id,
        potion.id,
        ready ? reuse.clips : JSON.stringify([{ name: 'pending.mp4', label: parseManifest(transform).name, pending: true }]),
        reuse.id,
        ctx.now(),
      )
    if (ready) {
      ctx.ledger.append(ctx.now(), { definitionId: transform.id, petId: pet.id, potionId: potion.id, type: 'drink', to: pet.owner_id })
      ctx.db.addNotification({ id: randomUUID(), userId: pet.owner_id, kind: 'potion_done', target: { type: 'pet', petId: pet.id }, title: '变身喝好了', body: '这只噜噜多了一段新片子，点开就能看。' })
    }
  })
}

/** Open a reuse row for a new job; the job settles it later. */
export function openReuse(ctx: MintContext, pet: PetRow, transform: ItemRow, potionId: string): ClipReuseRow {
  const id = randomUUID()
  ctx.db.raw
    .prepare("INSERT INTO clip_reuse (id, character_id, transform_id, status, source, potion_id, created_at) VALUES (?, ?, ?, 'generating', 'drink', ?, ?)")
    .run(id, pet.character_id, transform.id, potionId, ctx.now())
  return ctx.db.raw.prepare('SELECT * FROM clip_reuse WHERE id = ?').get(id) as unknown as ClipReuseRow
}

/** Publish a finished clip to every drink waiting on this row. */
export function settleReuse(ctx: MintContext, reuseId: string, clips: MintFile[]): void {
  ctx.tx(() => {
    const row = ctx.db.raw.prepare('SELECT * FROM clip_reuse WHERE id = ?').get(reuseId) as unknown as ClipReuseRow | undefined
    if (!row || row.status !== 'generating') return
    const json = JSON.stringify(clips)
    ctx.db.raw.prepare("UPDATE clip_reuse SET status = 'ready', clips = ? WHERE id = ?").run(json, reuseId)
    const waiters = ctx.db.raw.prepare('SELECT id, pet_id, potion_id FROM pet_transforms WHERE reuse_id = ?').all(reuseId) as unknown as {
      id: string
      pet_id: string
      potion_id: string | null
    }[]
    const at = ctx.now()
    for (const waiter of waiters) {
      ctx.db.raw.prepare('UPDATE pet_transforms SET clips = ? WHERE id = ?').run(json, waiter.id)
      if (waiter.potion_id === null) continue
      const drunk = ctx.db.raw.prepare("UPDATE potions SET status = 'used', used_at = ? WHERE id = ? AND status = 'generating'").run(at, waiter.potion_id)
      // A potion revoked mid-flight keeps its record but is not drunk.
      if (drunk.changes === 0) continue
      const pet = petById(ctx.db, waiter.pet_id)
      ctx.ledger.append(at, { definitionId: row.transform_id, petId: waiter.pet_id, potionId: waiter.potion_id, type: 'drink', to: pet.owner_id })
      ctx.db.addNotification({ id: randomUUID(), userId: pet.owner_id, kind: 'potion_done', target: { type: 'pet', petId: pet.id }, title: '变身喝好了', body: '这只噜噜多了一段新片子，点开就能看。' })
    }
  })
}

/**
 * A dead row: give every rider its potion back, drop the placeholders and
 * revoke the row so the next drink opens a fresh one.
 */
export function dropReuse(db: Db, reuseId: string): number {
  const waiters = db.raw
    .prepare('SELECT DISTINCT pet_id, potion_id FROM pet_transforms WHERE reuse_id = ?')
    .all(reuseId) as unknown as { pet_id: string; potion_id: string | null }[]
  for (const waiter of waiters) {
    if (waiter.potion_id === null) continue
    const back = db.raw.prepare("UPDATE potions SET status = 'unused', used_on_pet = NULL, used_at = NULL WHERE id = ? AND status IN ('generating', 'used')").run(waiter.potion_id)
    if (back.changes === 0) continue
    const pet = db.raw.prepare('SELECT * FROM pets WHERE id = ?').get(waiter.pet_id) as unknown as PetRow | undefined
    if (pet) db.addNotification({ id: randomUUID(), userId: pet.owner_id, kind: 'potion_failed', target: { type: 'potions' }, title: '变身没喝成', body: '药水还在背包里，可以稍后再试。' })
  }
  db.raw.prepare('DELETE FROM pet_transforms WHERE reuse_id = ?').run(reuseId)
  db.raw.prepare("UPDATE clip_reuse SET status = 'revoked' WHERE id = ?").run(reuseId)
  return waiters.length
}

/** A dead job: put every waiting potion back and let the next drink retry. */
export function failReuse(ctx: MintContext, reuseId: string, current: { potionId: string; userId: string }): void {
  dropReuse(ctx.db, reuseId)
  void current
}

/**
 * Boot reconciliation: a generating row or potion with no live render is a
 * crash leftover. Revoke the row and hand every rider its potion back.
 */
export function reconcileReuse(db: Db): number {
  const rows = db.raw.prepare("SELECT * FROM clip_reuse WHERE status = 'generating'").all() as unknown as ClipReuseRow[]
  let repaired = 0
  for (const row of rows) {
    const live = row.potion_id === null ? undefined : db.raw.prepare("SELECT 1 FROM mint_attempts WHERE potion_id = ? AND state IN ('running', 'assembling')").get(row.potion_id)
    if (live) continue
    dropReuse(db, row.id)
    repaired += 1
  }
  // Leader potions claimed before their attempt existed.
  const claimed = db.raw.prepare("SELECT id FROM potions WHERE status = 'generating'").all() as unknown as { id: string }[]
  for (const potion of claimed) {
    const live = db.raw.prepare("SELECT 1 FROM mint_attempts WHERE potion_id = ? AND state IN ('running', 'assembling')").get(potion.id)
    if (live) continue
    const held = db.raw.prepare('SELECT 1 FROM pet_transforms WHERE potion_id = ?').get(potion.id)
    if (held) continue
    db.raw.prepare("UPDATE potions SET status = 'unused', used_on_pet = NULL, used_at = NULL WHERE id = ? AND status = 'generating'").run(potion.id)
    repaired += 1
  }
  return repaired
}

/**
 * Accounts that picked a pet before picking set the active one keep exactly
 * one pet and no portrait. Safe to run on every boot.
 */
export function backfillActivePets(db: Db): number {
  const changed = db.raw
    .prepare(
      `UPDATE agents SET active_pet_id = (SELECT p.id FROM pets p WHERE p.owner_id = agents.user_id AND p.status = 'active' ORDER BY p.created_at, p.rowid LIMIT 1), updated_at = ?
       WHERE active_pet_id IS NULL AND (SELECT COUNT(*) FROM pets p WHERE p.owner_id = agents.user_id AND p.status = 'active') = 1`,
    )
    .run(Date.now())
  return Number(changed.changes)
}

/** Stable identity for the prompt: only changes when the active pet or its clips change. */
export function appearanceOf(db: Db, userId: string): { name: string; pet: string | null; character: string | null; actions: string[] } {
  const agent = db.raw.prepare('SELECT name, active_pet_id FROM agents WHERE user_id = ?').get(userId) as { name: string; active_pet_id: string | null } | undefined
  const pet = agent?.active_pet_id ? db.raw.prepare("SELECT id, name, character_id FROM pets WHERE id = ? AND owner_id = ? AND status = 'active'").get(agent.active_pet_id, userId) as { id: string; name: string; character_id: string } | undefined : undefined
  const name = agent?.name ?? '噜噜'
  if (!pet) return { name, pet: null, character: null, actions: [] }
  const item = itemById(db, pet.character_id)
  const labels = new Set<string>()
  const add = (clips: string): void => {
    const first = (JSON.parse(clips) as { states?: Record<string, { label?: string }> }[])[0]
    for (const [key, state] of Object.entries(first?.states ?? {})) labels.add(state.label?.trim() || CHARACTER_STATES.find((row) => row.key === key)?.label || key)
  }
  if (item) add(item.clips)
  const transforms = db.raw.prepare('SELECT transform_id, clips FROM pet_transforms WHERE pet_id = ? ORDER BY created_at, id').all(pet.id) as { transform_id: string; clips: string }[]
  for (const row of transforms) {
    const transform = itemById(db, row.transform_id)
    const first = (JSON.parse(row.clips) as { label?: string; pending?: boolean }[])[0]
    if (first?.pending === true) continue
    const label = first?.label?.trim() || (transform ? parseManifest(transform).name : '')
    if (label !== '') labels.add(label)
  }
  return { name, pet: pet.name, character: item ? parseManifest(item).name : null, actions: [...labels] }
}
