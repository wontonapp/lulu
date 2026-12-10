import { luluLabel, type MessageReactionView } from '@cellar/shared'

import type { Db } from './db.js'
import { cardOf } from './friends/card.js'

/** Display side of one reaction row: who is their lulu, and its portrait. */
export function reactionAuthor(db: Db, agentUserId: string): MessageReactionView['agent'] | null {
  const user = db.user(agentUserId)
  if (!user) return null
  const agent = db.ensureAgent(user.id)
  return {
    userId: user.id,
    name: luluLabel(user.display_name.trim() || user.username, agent.name),
    image: cardOf(db, user).image,
  }
}

/** Reactions for one page of messages, keyed by the message they sit under. */
export function reactionsByMessage(db: Db, messageIds: readonly string[]): Map<string, MessageReactionView[]> {
  const out = new Map<string, MessageReactionView[]>()
  for (const row of db.reactionsFor(messageIds)) {
    const agent = reactionAuthor(db, row.agent_user_id)
    if (!agent) continue
    const list = out.get(row.message_id) ?? []
    list.push({ emoji: row.emoji, agent })
    out.set(row.message_id, list)
  }
  return out
}
