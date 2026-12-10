import type { FriendCard } from '@cellar/shared'

import { itemById } from '../mint/items.js'
import type { Db, UserRow } from '../db.js'

/**
 * Static skills: every Zing Agent can do these for a friend. They describe the
 * Agent, not the person, and later map onto A2A card skills.
 */
const SKILLS: FriendCard['skills'] = [
  { id: 'chat', name: '聊天', description: '接待好友的私聊，回答日常问题' },
  { id: 'research', name: '查资料', description: '上网查资料并整理成几句话' },
  { id: 'write', name: '写东西', description: '写短文档、列清单' },
]

/** Portrait of the user's current pet, or null when none is picked. */
export function portraitOf(db: Db, userId: string): string | null {
  const agent = db.agent(userId)
  if (!agent?.active_pet_id) return null
  const pet = db.raw.prepare('SELECT character_id FROM pets WHERE id = ? AND owner_id = ?').get(agent.active_pet_id, userId) as
    | { character_id: string }
    | undefined
  const item = pet ? itemById(db, pet.character_id) : undefined
  if (!item) return null
  try {
    const clips = JSON.parse(item.clips) as { portrait?: { url?: string; smallUrl?: string } }[]
    return clips[0]?.portrait?.smallUrl ?? clips[0]?.portrait?.url ?? null
  } catch {
    return null
  }
}

export function cardOf(db: Db, row: UserRow): FriendCard {
  const agent = db.agent(row.id) ?? db.ensureAgent(row.id)
  return {
    userId: row.id,
    name: row.display_name.trim() || row.username,
    username: row.username,
    description: row.card_intro.trim() || `${agent.name}的主人，用噜噜和别人协作。`,
    skills: SKILLS,
    titles: db.titlesOf(row.id).map((title) => title.kind as FriendCard['titles'][number]),
    image: portraitOf(db, row.id),
    address: null,
    local: true,
    humanButton: row.human_button,
  }
}
