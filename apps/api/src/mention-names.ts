import { luluLabel } from '@cellar/shared'

import type { Db } from './db.js'

/**
 * Text quoted out of a chat into an owner's card, notification or push: the
 * stored `@[user:<id>]` / `@[lulu:<id>]` codes become the labels the group
 * shows, so no internal id reaches the reader. Text sent on as a chat line
 * keeps its codes, since they are what make a mention reach someone; the one
 * exception is an owner-card draft, because ownerReply adds the asker's code itself.
 */
export function mentionNames(db: Db, text: string): string {
  return text.replace(/@\[(user|lulu):([^\]]+)\]/g, (_token, kind: string, id: string) => {
    const user = db.user(id)
    if (!user) return '@有人'
    const name = user.display_name.trim() || user.username
    return `@${kind === 'lulu' ? luluLabel(name, db.ensureAgent(id).name) : name}`
  })
}
