import type { Db } from '../db.js'
import { EDITION_SIZE } from './constants.js'
import { alphaNames, alphaPortrait, mediaUrl, PORTRAIT, viewClips, type MediaClip } from './media.js'
import { Tax } from './tax.js'
import type { ItemRow, MintKind, MintManifest } from './types.js'

export function parseManifest(row: ItemRow): MintManifest {
  return JSON.parse(row.manifest) as MintManifest
}

export function itemById(db: Db, id: string): ItemRow | undefined {
  return db.raw.prepare('SELECT * FROM item_definitions WHERE id = ?').get(id) as unknown as ItemRow | undefined
}

export function remaining(row: ItemRow): number | null {
  return row.edition_size === null ? null : row.edition_size - row.issued
}

/** Allocates the human-facing number; never reused because the counter is. */
export function nextDefinitionId(db: Db, kind: MintKind): string {
  const row = db.raw.prepare('SELECT last FROM mint_counters WHERE kind = ?').get(kind) as { last: number } | undefined
  const next = (row?.last ?? 0) + 1
  if (row) db.raw.prepare('UPDATE mint_counters SET last = ? WHERE kind = ?').run(next, kind)
  else db.raw.prepare('INSERT INTO mint_counters (kind, last) VALUES (?, ?)').run(kind, next)
  return `ZING-${kind === 'character' ? 'C' : 'T'}-${String(next).padStart(6, '0')}`
}

export function insertItem(
  db: Db,
  input: {
    id: string
    kind: MintKind
    creatorId: string
    manifest: MintManifest
    contentHash: string
    embedding: number[] | null
    clips: unknown[]
    showcasePet: string | null
    at: number
    editionSize?: number | null
    issued?: number
  },
): ItemRow {
  db.raw
    .prepare(
      `INSERT INTO item_definitions
        (id, kind, creator_id, operator_id, operator_since, edition_size, issued, content_hash, embedding,
         manifest, clips, showcase_pet, price, listed, status, version, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, 'active', 0, ?)`,
    )
    .run(
      input.id,
      input.kind,
      input.creatorId,
      input.creatorId,
      input.at,
      input.editionSize === undefined ? EDITION_SIZE : input.editionSize,
      input.issued ?? 1,
      input.contentHash,
      input.embedding === null ? null : JSON.stringify(input.embedding),
      JSON.stringify(input.manifest),
      JSON.stringify(input.clips),
      input.showcasePet,
      input.at,
    )
  return itemById(db, input.id)!
}

export interface ItemView {
  id: string
  kind: MintKind
  creatorId: string
  operatorId: string
  operatorSince: string
  editionSize: number | null
  issued: number
  remaining: number | null
  contentHash: string
  manifest: MintManifest
  /** Alpha WebP when the item has a transparent still, else the original. */
  portrait: string | null
  /** Original still, used when the transparent picture cannot decode. */
  portraitFallback?: string
  portraitAlpha?: { png: string; webp: string }
  transparentPortrait?: boolean
  /** 384px portrait for lists; absent on old rows. */
  portraitSmall?: string
  /** Multi-angle sheet (1024 detail) when the character has one. */
  turnaround?: string | null
  turnaroundSmall?: string
  clips: MediaClip[]
  showcasePet: string | null
  /** Seller's own share; official rows derive it from the fixed total. */
  authorPrice: number
  price: number | null
  platformFee: number
  listed: boolean
  status: string
  version: number
  createdAt: string
  creatorName?: string
  operatorName?: string
}

function clipsHavePortrait(clips: string): boolean {
  const rows = JSON.parse(clips) as { portrait?: { fileId?: string } }[]
  return typeof rows[0]?.portrait?.fileId === 'string'
}

function portraitOf(row: ItemRow): { url: string; small?: string } {
  const clips = JSON.parse(row.clips) as { portrait?: { url?: string; fileId?: string; smallUrl?: string } }[]
  const portrait = clips[0]?.portrait
  const url = (portrait?.fileId ? portrait.url : undefined) ?? mediaUrl('items', row.id, PORTRAIT)
  return { url, ...(portrait?.smallUrl ? { small: portrait.smallUrl } : {}) }
}
/** Generated 384px alpha still; `null` until the first scan writes one. */
export const PORTRAIT_ALPHA_SMALL = 'portrait-alpha-384.webp'
export function hasItemFile(db: Db, id: string, name: string): boolean {
  return db.raw.prepare('SELECT 1 FROM gen_files WHERE item_id = ? AND name = ? LIMIT 1').get(id, name) !== undefined
}

export function viewItem(db: Db, row: ItemRow): ItemView {
  const owner = db.user(row.operator_id)
  const creator = db.user(row.creator_id)
  const tax = new Tax(db)
  const fee = tax.fee(row)
  const price = tax.total(row)
  const official = row.operator_id === 'platform'
  const manifest = parseManifest(row)
  const alpha = row.kind === 'character' ? alphaPortrait(manifest) : undefined
  return {
    id: row.id,
    kind: row.kind,
    creatorId: row.creator_id,
    operatorId: row.operator_id,
    operatorSince: new Date(row.operator_since).toISOString(),
    editionSize: row.edition_size,
    issued: row.issued,
    remaining: remaining(row),
    contentHash: row.content_hash,
    manifest,
    clips: viewClips('items', row.id, JSON.parse(row.clips), alphaNames(manifest)),
    ...(() => {
      if (row.kind !== 'character' && !clipsHavePortrait(row.clips)) return { portrait: null }
      const own = portraitOf(row)
      if (!alpha) return { portrait: own.url, ...(own.small ? { portraitSmall: own.small } : {}) }
      const small = hasItemFile(db, row.id, PORTRAIT_ALPHA_SMALL) ? mediaUrl('items', row.id, PORTRAIT_ALPHA_SMALL) : undefined
      return {
        portrait: mediaUrl('items', row.id, alpha.webp),
        portraitFallback: own.url,
        portraitAlpha: { png: mediaUrl('items', row.id, alpha.png), webp: mediaUrl('items', row.id, alpha.webp) },
        transparentPortrait: true,
        ...(small ? { portraitSmall: small } : {}),
      }
    })(),
    ...(() => {
      const turn = (JSON.parse(row.clips) as { turnaround?: { url?: string; smallUrl?: string } }[])[0]?.turnaround
      if (!turn?.url) return {}
      return { turnaround: turn.url, ...(turn.smallUrl ? { turnaroundSmall: turn.smallUrl } : {}) }
    })(),
    showcasePet: row.showcase_pet,
    authorPrice: official ? Math.max(0, (price ?? 0) - fee) : (row.author_price ?? 0),
    price,
    platformFee: fee,
    listed: row.listed === 1,
    status: row.status,
    version: row.version,
    createdAt: new Date(row.created_at).toISOString(),
    ...(creator ? { creatorName: creator.display_name } : {}),
    ...(owner ? { operatorName: owner.display_name } : {}),
  }
}

