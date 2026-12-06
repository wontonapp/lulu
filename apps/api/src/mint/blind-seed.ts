import type { Db } from '../db.js'

/**
 * Starter gacha: one official character machine, one potion machine and the
 * nine theme machines the owner still has to stock. Entries come from the
 * platform catalog, so a new official character joins the base machine on boot.
 * The hidden star pup has no art yet: its row carries the name and the machine
 * skips it until a portrait exists.
 */
const HIDDEN_ID = 'starry-white'
const HIDDEN_NAME = '星空小白'

const MACHINES: { id: string; title: string; kind: 'character' | 'transform'; category: 'basic' | 'potion' | 'theme'; color: string; price: number; enabled: number; ord: number }[] = [
  { id: 'basic', title: '基础款', kind: 'character', category: 'basic', color: '#d98e54', price: 10, enabled: 1, ord: 0 },
  { id: 'potions', title: '药水', kind: 'transform', category: 'potion', color: '#8f7cc4', price: 3, enabled: 1, ord: 1 },
  { id: 'theme-cats', title: '喵星人', kind: 'character', category: 'theme', color: '#e8a0b4', price: 10, enabled: 0, ord: 10 },
  { id: 'theme-dogs', title: '汪星人', kind: 'character', category: 'theme', color: '#c9a06a', price: 10, enabled: 0, ord: 11 },
  { id: 'theme-workers', title: '打工人', kind: 'character', category: 'theme', color: '#8fa3b8', price: 10, enabled: 0, ord: 12 },
  { id: 'theme-dessert', title: '甜品屋', kind: 'character', category: 'theme', color: '#e8b4c8', price: 10, enabled: 0, ord: 13 },
  { id: 'theme-forest', title: '森林', kind: 'character', category: 'theme', color: '#7fae7a', price: 10, enabled: 0, ord: 14 },
  { id: 'theme-ocean', title: '海洋', kind: 'character', category: 'theme', color: '#6fa8c9', price: 10, enabled: 0, ord: 15 },
  { id: 'theme-festival', title: '节日', kind: 'character', category: 'theme', color: '#d96b6b', price: 10, enabled: 0, ord: 16 },
  { id: 'theme-weather', title: '天气', kind: 'character', category: 'theme', color: '#9aa7d6', price: 10, enabled: 0, ord: 17 },
  { id: 'theme-dino', title: '恐龙乐园', kind: 'character', category: 'theme', color: '#8bbf8f', price: 10, enabled: 0, ord: 18 },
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

function stock(db: Db, machine: string, kind: 'character' | 'transform', tiers: Record<string, 'common' | 'rare' | 'hidden'>): void {
  const rows = db.raw.prepare('SELECT id FROM item_definitions WHERE creator_id = ? AND kind = ?').all('platform', kind) as { id: string }[]
  const insert = db.raw.prepare('INSERT OR IGNORE INTO blind_entries (machine_id, item_id, tier) SELECT ?, id, ? FROM item_definitions WHERE id = ?')
  for (const row of rows) insert.run(machine, tiers[row.id] ?? 'common', row.id)
}

export function ensureBlindMachines(db: Db): void {
  // Official items are unlimited now; already issued copies stay valid.
  db.raw.exec("UPDATE item_definitions SET edition_size = NULL WHERE creator_id = 'platform'")
  const at = Date.now()
  db.raw.exec('BEGIN')
  try {
    for (const machine of MACHINES) {
      db.raw.prepare('INSERT OR IGNORE INTO blind_machines (id, title, kind, category, color, price, enabled, ord, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(machine.id, machine.title, machine.kind, machine.category, machine.color, machine.price, machine.enabled, machine.ord, at)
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
    db.raw.exec('COMMIT')
  } catch (error) {
    db.raw.exec('ROLLBACK')
    throw error
  }
}
