import type { Db } from '../db.js'
import { BODY_CHARACTERS } from './body-characters.js'
import { STARTER_CHARACTERS } from './constants.js'

/**
 * Starter gacha: base, potions and three round theme machines. Seed entries are
 * round heads only; starters, body characters and retired rows stay out. Admins
 * can add any non-starter back by hand, and that entry survives later boots.
 */
const HIDDEN_ID = 'starry-white'
const HIDDEN_NAME = '星空小白'

const MACHINES: { id: string; title: string; kind: 'character' | 'transform'; category: 'basic' | 'potion' | 'theme'; color: string; price: number; enabled: number; ord: number; roles?: Record<string, 'common' | 'rare' | 'hidden'> }[] = [
  { id: 'basic', title: '基础款', kind: 'character', category: 'basic', color: '#d98e54', price: 10, enabled: 1, ord: 0 },
  { id: 'potions', title: '药水', kind: 'transform', category: 'potion', color: '#8f7cc4', price: 3, enabled: 1, ord: 1 },
  { id: 'theme-zodiac', title: '十二生肖', kind: 'character', category: 'theme', color: '#d9a45b', price: 10, enabled: 1, ord: 10, roles: {
    'theme-zodiac-1-shu': 'common', 'theme-zodiac-2-niu': 'common', 'theme-zodiac-3-she': 'common', 'theme-zodiac-4-ma': 'common',
    'theme-zodiac-5-hou': 'common', 'theme-zodiac-6-zhongguolong': 'hidden', 'theme-zodiac-7-ji': 'common',
    tiger: 'rare', bunny: 'common', lamb: 'common', piglet: 'common', puppy: 'common',
  } },
  { id: 'theme-forest', title: '森林动物', kind: 'character', category: 'theme', color: '#7fae7a', price: 10, enabled: 1, ord: 11, roles: {
    'theme-forest-8-songshu': 'common', 'theme-forest-9-xiaolu': 'hidden',
    bear: 'common', fox: 'common', owl: 'common', hedgehog: 'common', redpanda: 'rare', panda: 'common',
  } },
  { id: 'theme-ocean', title: '水里的朋友', kind: 'character', category: 'theme', color: '#6fa8c9', price: 10, enabled: 1, ord: 12, roles: {
    'theme-ocean-8-heto': 'common', 'theme-ocean-9-shuimu': 'hidden', 'theme-ocean-10-xiaojingyu': 'common',
    penguin: 'common', seal: 'common', otter: 'rare', axolotl: 'common', frog: 'common',
  } },
]

const CHARACTER_TIERS: Record<string, 'common' | 'rare' | 'hidden'> = { dragon: 'rare', [HIDDEN_ID]: 'hidden' }
const POTION_TIERS: Record<string, 'common' | 'rare' | 'hidden'> = {
  stretch: 'rare', squash: 'rare', sparkle: 'hidden',
}

/** Old category machines fold into the new ones: opens, frames and the best pity move along. */
function fold(db: Db, to: string, from: string[]): void {
  const list = from.map(() => '?').join(', ')
  const exists = db.raw.prepare(`SELECT COUNT(*) AS n FROM blind_machines WHERE id IN (${list})`).get(...from) as { n: number }
  if (exists.n === 0) return
  db.raw.prepare(`UPDATE blind_opens SET machine_id = ? WHERE machine_id IN (${list})`).run(to, ...from)
  db.raw
    .prepare(`INSERT OR IGNORE INTO avatar_frames (user_id, machine_id, created_at) SELECT user_id, ?, MIN(created_at) FROM avatar_frames WHERE machine_id IN (${list}) GROUP BY user_id`)
    .run(to, ...from)
  db.raw
    .prepare(`INSERT INTO blind_pity (user_id, machine_id, since_rare, since_hidden) SELECT user_id, ?, MAX(since_rare), MAX(since_hidden) FROM blind_pity WHERE machine_id IN (${list}) GROUP BY user_id ON CONFLICT(user_id, machine_id) DO UPDATE SET since_rare = MAX(since_rare, excluded.since_rare), since_hidden = MAX(since_hidden, excluded.since_hidden)`)
    .run(to, ...from)
  db.raw.prepare(`DELETE FROM blind_machines WHERE id IN (${list})`).run(...from)
}

function stockOne(db: Db, machine: string, id: string, tier: 'common' | 'rare' | 'hidden'): void {
  db.raw.prepare("INSERT OR IGNORE INTO blind_entries (machine_id, item_id, tier, manual) SELECT ?, id, ?, 0 FROM item_definitions WHERE id = ? AND status = 'active'")
    .run(machine, tier, id)
}

function stock(db: Db, machine: string, kind: 'character' | 'transform', tiers: Record<string, 'common' | 'rare' | 'hidden'>): void {
  const rows = db.raw.prepare("SELECT id FROM item_definitions WHERE creator_id = 'platform' AND kind = ? AND status = 'active'").all(kind) as { id: string }[]
  const insert = db.raw.prepare('INSERT OR IGNORE INTO blind_entries (machine_id, item_id, tier, manual) SELECT ?, id, ?, 0 FROM item_definitions WHERE id = ?')
  for (const row of rows) {
    if (kind === 'character' && ((BODY_CHARACTERS as readonly string[]).includes(row.id) || (STARTER_CHARACTERS as readonly string[]).includes(row.id) || (machine === 'basic' && row.id.startsWith('theme-')))) continue
    insert.run(machine, tiers[row.id] ?? 'common', row.id)
  }
}

export function ensureBlindMachines(db: Db): void {
  const at = Date.now()
  db.raw.exec('BEGIN IMMEDIATE')
  try {
    // Round heads only: starters always leave, body/retired entries go unless an admin added them.
    const body = BODY_CHARACTERS.map(() => '?').join(', ')
    const starters = STARTER_CHARACTERS.map(() => '?').join(', ')
    db.raw.prepare(`DELETE FROM blind_entries WHERE item_id IN (${starters})`).run(...STARTER_CHARACTERS)
    db.raw.prepare(`DELETE FROM blind_entries WHERE manual = 0 AND item_id IN (${body})`).run(...BODY_CHARACTERS)
    db.raw.exec("DELETE FROM blind_entries WHERE item_id IN (SELECT id FROM item_definitions WHERE status != 'active')")
    for (const machine of MACHINES) {
      db.raw.prepare('INSERT OR IGNORE INTO blind_machines (id, title, kind, category, color, price, enabled, ord, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(machine.id, machine.title, machine.kind, machine.category, machine.color, machine.price, machine.enabled, machine.ord, at)
    }
    const migrated = db.raw.prepare("SELECT 1 FROM meta WHERE key = 'theme_machines_v2'").get()
    if (!migrated) {
      const retired = ['theme-cats', 'theme-dogs', 'theme-workers', 'theme-dessert', 'theme-festival', 'theme-weather', 'theme-dino']
      const slots = retired.map(() => '?').join(', ')
      db.raw.prepare(`UPDATE blind_machines SET enabled = 0 WHERE id IN (${slots})`).run(...retired)
      db.raw.prepare("UPDATE blind_machines SET title = '森林动物', enabled = 1 WHERE id = 'theme-forest'").run()
      db.raw.prepare("UPDATE blind_machines SET title = '水里的朋友', enabled = 1 WHERE id = 'theme-ocean'").run()
      db.raw.exec("DELETE FROM blind_entries WHERE machine_id = 'basic' AND manual = 0 AND item_id LIKE 'theme-%'")
      db.raw.prepare("INSERT INTO meta (key, value) VALUES ('theme_machines_v2', '1')").run()
    }
    // Named slot ahead of the art; the platform roster overwrites the row in
    // place once the material lands under the same id.
    db.raw.prepare(`INSERT OR IGNORE INTO item_definitions (id, kind, creator_id, operator_id, operator_since, issued, content_hash, manifest, clips, listed, status, created_at)
      VALUES (?, 'character', 'platform', 'platform', ?, 0, '', ?, '[]', 0, 'active', ?)`)
      .run(HIDDEN_ID, at, JSON.stringify({ name: HIDDEN_NAME, description: '', attributes: { platform: 'true' }, actions: [], aiGenerated: true }), at)
    fold(db, 'basic', ['plush', 'forest', 'water'])
    fold(db, 'potions', ['daily-moves', 'surprise-moves'])
    stock(db, 'basic', 'character', CHARACTER_TIERS)
    stock(db, 'potions', 'transform', POTION_TIERS)
    for (const machine of MACHINES) if (machine.roles) for (const [id, tier] of Object.entries(machine.roles)) stockOne(db, machine.id, id, tier)
    db.raw.exec('COMMIT')
  } catch (error) {
    db.raw.exec('ROLLBACK')
    throw error
  }
}
