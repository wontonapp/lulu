import type { ContactSearchHit, ContactView, FriendCard, HumanButton, NotificationTarget } from '@cellar/shared'

import type { ContactRow, Db, UserRow } from '../db.js'
import { HttpError } from '../tasks.js'
import { cardOf } from './card.js'
import type { Analytics } from '../analytics/service.js'

export interface FriendsDeps {
  db: Db
  analytics: Analytics
  notify(input: { userId: string; kind: string; title: string; body: string; target: NotificationTarget; taskId?: string; dmId?: string; dedupeKey?: string; actorId?: string }): void
}

/** Contact book: search, requests, friendship, stars and blocks. */
export class Friends {
  readonly #deps: FriendsDeps

  constructor(deps: FriendsDeps) {
    this.#deps = deps
  }

  #user(id: string): UserRow {
    const row = this.#deps.db.user(id)
    if (!row || row.disabled === 1) throw new HttpError(404, 'not_found', '没有这个人')
    return row
  }

  #relation(me: string, peer: string): ContactRow | undefined {
    return this.#deps.db.contact(me, peer)
  }

  search(me: string, raw: string): { hits: ContactSearchHit[] } {
    const query = raw.trim().slice(0, 60)
    if (query === '') return { hits: [] }
    const hits = this.#deps.db.searchUsers(me, query, 20).map((row) => ({
      card: cardOf(this.#deps.db, row),
      status: this.#relation(me, row.id)?.status ?? null,
      starred: this.#relation(me, row.id)?.starred === 1,
      trusted: this.#relation(me, row.id)?.trusted === 1,
    }))
    return { hits }
  }

  card(me: string, peerId: string): { card: FriendCard; status: ContactRow['status'] | null; starred: boolean; trusted: boolean } {
    const self = this.#deps.db.user(peerId)
    const row = me === peerId && self ? self : this.#user(peerId)
    const relation = this.#relation(me, peerId)
    return { card: cardOf(this.#deps.db, row), status: relation?.status ?? null, starred: relation?.starred === 1, trusted: relation?.trusted === 1 }
  }

  list(me: string): { contacts: ContactView[]; requests: ContactView[]; outgoing: ContactView[]; blockedBy: ContactView[] } {
    const db = this.#deps.db
    const view = (row: ContactRow): ContactView => {
      const peer = db.user(row.friend_id)!
      const dm = db.dmBetween(me, row.friend_id)
      const task = dm ? db.task(dm.task_id) : undefined
      const last = task ? db.lastRenderableMessage(task.id) : undefined
      const unread = task ? db.unreadFor(task.id, db.taskReadSeq(me, task.id), me, 'dm').count : 0
      return {
        userId: row.friend_id,
        name: peer.display_name.trim() || peer.username,
        username: peer.username,
        image: cardOf(db, peer).image,
        status: row.status,
        starred: row.starred === 1,
        trusted: row.trusted === 1,
        dmId: dm?.id ?? null,
        dmTaskId: dm?.task_id ?? null,
        lastMessage: last?.text.trim().slice(0, 80) || null,
        unread,
        updatedAt: new Date(row.updated_at).toISOString(),
      }
    }
    const contacts = db.contactsOf(me, ['accepted', 'blocked']).map(view)
    const requests = db.incomingRequests(me).map(view)
    const outgoing = db.contactsOf(me, ['pending_out']).map(view)
    const blockedBy = db
      .raw.prepare("SELECT * FROM contacts WHERE friend_id = ? AND status = 'blocked'").all(me) as unknown as ContactRow[]
    return {
      contacts,
      requests,
      outgoing,
      blockedBy: blockedBy
        .filter((row) => !db.contact(me, row.user_id))
        .map((row) => {
          const peer = db.user(row.user_id)!
          return { ...view({ ...row, friend_id: row.user_id, starred: 0, trusted: 0 }), name: peer.display_name.trim() || peer.username }
        }),
    }
  }

  request(me: string, peerId: string): { status: ContactRow['status']; autoAccepted: boolean } {
    if (me === peerId) throw new HttpError(400, 'invalid_input', '不能加自己')
    const peer = this.#user(peerId)
    const db = this.#deps.db
    if (db.blockedBy(me, peerId)) throw new HttpError(409, 'blocked', `${peer.display_name || peer.username} 把你拉黑了，加不了`)
    if (this.#relation(peerId, me)?.status === 'blocked') throw new HttpError(409, 'blocked', `你拉黑了${peer.display_name || peer.username}，先取消拉黑`)
    const mine = this.#relation(me, peerId)
    if (mine?.status === 'accepted') throw new HttpError(409, 'conflict', '已经是好友了')
    if (mine?.status === 'pending_out') throw new HttpError(409, 'conflict', '已经发过请求，等对方同意')
    const meRow = db.user(me)!
    if (mine?.status === 'pending_in') {
      // Both directions asked at the same time: the second request accepts.
      db.putContact(me, peerId, 'accepted')
      db.putContact(peerId, me, 'accepted')
      db.markKindFromRead(me, 'friend_request', peerId)
      this.#deps.analytics.track({ id: me }, 'friend.accepted', {})
      this.#deps.notify({
        userId: peerId,
        kind: 'friend_accepted',
        target: { type: 'contacts' },
        title: `${meRow.display_name || meRow.username} 也加了你，现在是好友`,
        body: '去通讯录说句话吧。',
        actorId: me,
      })
      return { status: 'accepted', autoAccepted: true }
    }
    db.putContact(me, peerId, 'pending_out')
    db.putContact(peerId, me, 'pending_in')
    this.#deps.analytics.track({ id: me }, 'friend.requested', {})
    this.#deps.notify({
      userId: peerId,
      kind: 'friend_request',
      target: { type: 'contacts' },
      title: `${meRow.display_name || meRow.username} 想加你好友`,
      body: '同意后 TA 的噜噜才能给你发私聊。',
      actorId: me,
    })
    return { status: 'pending_out', autoAccepted: false }
  }

  accept(me: string, fromId: string): void {
    const row = this.#relation(me, fromId)
    if (row?.status !== 'pending_in') throw new HttpError(404, 'not_found', '没有这条好友请求')
    const db = this.#deps.db
    if (db.contact(fromId, me)?.status === 'blocked') throw new HttpError(409, 'blocked', '对方刚把你拉黑了')
    db.putContact(me, fromId, 'accepted')
    db.putContact(fromId, me, 'accepted')
    this.#deps.analytics.track({ id: me }, 'friend.accepted', {})
    this.#deps.notify({
      userId: fromId,
      kind: 'friend_accepted',
      target: { type: 'contacts' },
      title: `${db.user(me)?.display_name || me} 同意了你的好友请求`,
      body: '现在可以私聊了。',
      actorId: me,
    })
    db.markKindFromRead(me, 'friend_request', fromId)
  }

  decline(me: string, fromId: string): void {
    if (this.#relation(me, fromId)?.status !== 'pending_in') throw new HttpError(404, 'not_found', '没有这条好友请求')
    this.#deps.db.deleteContactPair(me, fromId)
    this.#deps.db.markKindFromRead(me, 'friend_request', fromId)
  }

  remove(me: string, peerId: string): void {
    if (this.#relation(me, peerId)?.status !== 'accepted') throw new HttpError(404, 'not_found', '不是好友')
    this.#deps.db.deleteContactPair(me, peerId)
  }

  star(me: string, peerId: string, starred: boolean): void {
    if (this.#relation(me, peerId)?.status !== 'accepted') throw new HttpError(404, 'not_found', '不是好友')
    this.#deps.db.setContactStarred(me, peerId, starred)
  }

  /** Validate the peer before writing either switch, then return the stored row. */
  update(me: string, peerId: string, patch: { starred?: boolean; trusted?: boolean }): { starred: boolean; trusted: boolean } {
    this.#user(peerId)
    const relation = this.#relation(me, peerId)
    if (relation?.status !== 'accepted') throw new HttpError(404, 'not_found', '不是好友')
    if (patch.starred !== undefined) this.#deps.db.setContactStarred(me, peerId, patch.starred)
    if (patch.trusted !== undefined) this.#deps.db.setContactTrusted(me, peerId, patch.trusted)
    const saved = this.#relation(me, peerId)!
    return { starred: saved.starred === 1, trusted: saved.trusted === 1 }
  }

  block(me: string, peerId: string): void {
    if (me === peerId) throw new HttpError(400, 'invalid_input', '不能拉黑自己')
    this.#user(peerId)
    const db = this.#deps.db
    db.putContact(me, peerId, 'blocked')
    db.deleteContact(peerId, me)
  }

  unblock(me: string, peerId: string): void {
    if (this.#relation(me, peerId)?.status !== 'blocked') throw new HttpError(404, 'not_found', '没有拉黑对方')
    const db = this.#deps.db
    // A stranger only had my one-sided row; restore friendship only if the
    // other side still has theirs (blocking removed it).
    if (!db.contact(peerId, me)) db.deleteContact(me, peerId)
    else {
      db.putContact(me, peerId, 'accepted')
      db.putContact(peerId, me, 'accepted')
    }
  }

  /** The friend row both ways must say accepted. */
  requireFriends(me: string, peerId: string): UserRow {
    const peer = this.#user(peerId)
    if (this.#relation(me, peerId)?.status !== 'accepted' || this.#relation(peerId, me)?.status !== 'accepted') {
      throw new HttpError(403, 'not_friend', '还不是好友，先加好友')
    }
    if (this.#relation(peerId, me)?.status === 'blocked') throw new HttpError(403, 'blocked', `${peer.display_name || peer.username} 把你拉黑了`)
    return peer
  }

  /**
   * A group invite may go out before the friendship settles: a request either
   * way is enough, and the peer joins once they accept. Blocks still win.
   */
  requireInvitable(me: string, peerId: string): UserRow {
    const peer = this.#user(peerId)
    if (this.#relation(peerId, me)?.status === 'blocked') throw new HttpError(403, 'blocked', `${peer.display_name || peer.username} 把你拉黑了`)
    const mine = this.#relation(me, peerId)?.status
    if (mine === 'blocked') throw new HttpError(403, 'blocked', `你拉黑了${peer.display_name || peer.username}，先取消拉黑`)
    if (mine === 'accepted' || mine === 'pending_out' || mine === 'pending_in') return peer
    throw new HttpError(403, 'not_friend', '还不是好友，先在通讯录加这个人')
  }

  /** Ask-human visibility: all friends, starred friends only, or off. */
  mayAskHuman(peer: UserRow, me: string): boolean {
    if (peer.human_button === 'off') return false
    if (peer.human_button === 'starred') return this.#relation(peer.id, me)?.starred === 1
    return true
  }

  humanButtonOf(userId: string): HumanButton {
    return this.#deps.db.user(userId)?.human_button ?? 'all'
  }

  /** DM id for a pair, created with its backing task on first use. */
  async dm(me: string, peerId: string, create: (ownerId: string, friendId: string) => Promise<{ dmId: string; taskId: string }>): Promise<{ dmId: string; taskId: string }> {
    const existing = this.#deps.db.dmBetween(me, peerId)
    if (existing) return { dmId: existing.id, taskId: existing.task_id }
    return create(me, peerId)
  }
}
