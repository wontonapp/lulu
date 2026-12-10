import { rm } from 'node:fs/promises'

import { luluLabel, type FaceCodeView, type GroupInvite, type GroupLimitsPayload, type GroupMentionView, type GroupMessageView, type MessageReactionView, type GroupSummary, type GroupView, type NotificationTarget } from '@cellar/shared'

import type { SessionUser } from '../auth.js'
import type { ApiConfig } from '../config.js'
import type { Db, GroupCodeRow, GroupMemberRow, GroupRow, MessageRow, UserRow } from '../db.js'
import type { Analytics } from '../analytics/service.js'
import { HttpError, type TaskManager } from '../tasks.js'
import { cardOf } from '../friends/card.js'
import {
  FACE_CODE_MAX_TRIES,
  FACE_CODE_TTL_MS,
  GROUP_MAX_CHARS,
  GROUP_MAX_MEMBERS,
  GROUP_MAX_MENTIONS,
  GROUP_MIN_MEMBERS,
  GROUP_NAME_MAX,
  GROUP_PER_MINUTE,
} from '../friends/constants.js'
import type { Friends } from '../friends/service.js'
import type { Paths } from '../paths.js'
import { parseLimits, writeDayRule, type QuotaService } from '../quota.js'
import { assertNameAllowed } from '../names.js'
import { reactionsByMessage } from '../reactions.js'

export interface GroupDeps {
  db: Db
  analytics: Analytics
  tasks: TaskManager
  friends: Friends
  quota: QuotaService
  paths: Paths
  config: ApiConfig
  isViewing(taskId: string, userId: string): boolean
  notify(input: { userId: string; kind: string; title: string; body: string; target: NotificationTarget; taskId?: string; groupId?: string; dedupeKey?: string; actorId?: string }): void
  /** Refresh the bell without adding a row; renames also touch the owner and unjoined invitees. */
  ping(userId: string): void
}

interface GroupAccess {
  group: GroupRow
  member: GroupMemberRow
}

/** Who one `@[...]` token points at. */
export interface Mention {
  kind: 'user' | 'lulu'
  userId: string
}
/** Group chats: membership, messages and each member's own daily cap. */
export class Groups {
  readonly #deps: GroupDeps
  readonly #sent = new Map<string, number[]>()

  constructor(deps: GroupDeps) {
    this.#deps = deps
  }

  #user(id: string): UserRow {
    const row = this.#deps.db.user(id)
    if (!row || row.disabled === 1) throw new HttpError(404, 'not_found', '没有这个人')
    return row
  }

  #name(userId: string): string {
    return this.#deps.db.user(userId)?.display_name.trim() || this.#deps.db.user(userId)?.username || '有人'
  }

  /** Rule syntax splits on `;`, newlines and the scope colon, so keep them out. */
  #groupName(raw: string): string {
    const name = raw.trim().slice(0, GROUP_NAME_MAX)
    if (name === '') throw new HttpError(400, 'invalid_input', '群名不能为空')
    if (/[;:：\n]/.test(name)) throw new HttpError(400, 'invalid_input', '群名里不要用冒号、分号或换行')
    assertNameAllowed(name)
    return name
  }

  #member(viewer: string, groupId: string): GroupAccess {
    const group = this.#deps.db.groupById(groupId)
    const member = group ? this.#deps.db.groupMember(group.id, viewer) : undefined
    if (!group || !member) throw new HttpError(404, 'not_found', '群不存在或你不在里面')
    return { group, member }
  }

  #joined(viewer: string, groupId: string): GroupAccess {
    const access = this.#member(viewer, groupId)
    if (access.member.joined !== 1) throw new HttpError(403, 'join_required', '先加入这个群')
    return access
  }

  #owner(viewer: string, groupId: string): GroupAccess {
    const access = this.#joined(viewer, groupId)
    if (access.group.owner_id !== viewer) throw new HttpError(403, 'forbidden', '只有群主能改')
    return access
  }

  #rate(me: string, groupId: string): void {
    const key = `${groupId}\n${me}`
    const now = Date.now()
    const kept = (this.#sent.get(key) ?? []).filter((at) => at > now - 60_000)
    if (kept.length >= GROUP_PER_MINUTE) throw new HttpError(429, 'rate_limited', `一分钟最多 ${GROUP_PER_MINUTE} 条，歇一下`)
    kept.push(now)
    this.#sent.set(key, kept)
  }

  #portrait(userId: string): string | null {
    return cardOf(this.#deps.db, this.#user(userId)).image
  }

  #images(groupId: string): string[] {
    return this.#deps.db.groupMembers(groupId, true)
      .map((row) => this.#portrait(row.user_id))
      .filter((image): image is string => image !== null)
      .slice(0, 4)
  }

  #luluName(userId: string): string {
    const user = this.#deps.db.user(userId)
    const owner = user ? user.display_name.trim() || user.username : '有人'
    return luluLabel(owner, this.#deps.db.ensureAgent(userId).name)
  }

  #typingNames(taskId: string): string[] {
    return this.#deps.tasks.typingAgents(taskId).map((userId) => this.#luluName(userId))
  }

  /** Replaces stored `@[...]` tokens with the current labels for the list preview. */
  #codeText(groupId: string, text: string): string {
    return text.replace(/@\[(?:user|lulu):[^\]]+\]/g, (token) => {
      const match = /^@\[(user|lulu):([^\]]+)\]$/.exec(token)
      if (!match) return token
      const mention = this.#mentionView(groupId, match[1] as Mention['kind'], match[2]!)
      return mention ? `@${mention.name}` : token
    })
  }

  #unread(group: GroupRow, me: string): number {
    const task = this.#deps.db.task(group.task_id)
    if (!task) return 0
    return this.#deps.db.unreadFor(task.id, this.#deps.db.taskReadSeq(me, task.id), me, 'group').count
  }

  /** First unread message that mentions me; the list badge points at it. */
  #mentionId(group: GroupRow, me: string): string | null {
    const task = this.#deps.db.task(group.task_id)
    if (!task) return null
    const readSeq = this.#deps.db.taskReadSeq(me, task.id)
    const members = new Map<string, UserRow>()
    for (const row of this.#deps.db.groupMembers(group.id, true)) {
      const person = this.#deps.db.user(row.user_id)
      if (person) members.set(person.id, person)
    }
    const rows = this.#deps.db.raw
      .prepare("SELECT id, text FROM messages WHERE task_id = ? AND seq > ? AND role = 'user' AND sender_id IS NOT NULL AND sender_id != ? ORDER BY seq")
      .all(task.id, readSeq, me) as { id: string; text: string }[]
    for (const row of rows) if (this.mentions(group.id, row.text, { cap: false, members }).some((mention) => mention.userId === me)) return row.id
    return null
  }

  #message(me: string, groupId: string, row: MessageRow, reactions: Map<string, MessageReactionView[]>, peersReadSeq: number): GroupMessageView {
    const db = this.#deps.db
    const sender = row.sender_id ? db.user(row.sender_id) : undefined
    const name = sender ? sender.display_name.trim() || sender.username : ''
    return {
      id: row.id,
      seq: row.seq,
      clientId: row.role === 'user' && row.sender_id === me ? row.client_id : null,
      read: row.role === 'user' && row.sender_id === me && row.seq <= peersReadSeq,
      role: row.role === 'user' ? 'user' as const : sender ? 'assistant' as const : 'system' as const,
      text: row.text,
      notice: row.notice,
      noticeArg: row.notice_arg,
      attachments: JSON.parse(row.attachments) as string[],
      createdAt: new Date(row.created_at).toISOString(),
      mine: row.sender_id === me,
      agent: row.role === 'assistant' && sender !== undefined,
      sender: sender
        ? { userId: sender.id, name, agentName: row.role === 'assistant' ? this.#luluName(sender.id) : null, image: cardOf(db, sender).image }
        : null,
      reactions: reactions.get(row.id) ?? [],
      mentions: this.#mentionViews(groupId, row.text),
    }
  }

  list(me: string): { groups: GroupSummary[]; invites: GroupInvite[] } {
    const db = this.#deps.db
    const groups: GroupSummary[] = []
    const invites: GroupInvite[] = []
    for (const { group, member } of db.listGroups(me)) {
      if (member.joined !== 1) {
        invites.push({
          id: group.id,
          name: group.name,
          inviter: '',
          memberCount: db.groupMembers(group.id, true).length,
          images: this.#images(group.id),
          createdAt: new Date(group.created_at).toISOString(),
        })
        continue
      }
      const task = db.task(group.task_id)
      if (!task) continue
      const last = db.lastRenderableMessage(task.id)
      const unread = this.#unread(group, me)
      groups.push({
        id: group.id,
        name: group.name,
        memberCount: db.groupMembers(group.id, true).length,
        images: this.#images(group.id),
        lastMessage: last?.text.trim() ? this.#codeText(group.id, last.text.trim()).slice(0, 80) : null,
        unread,
        mentionId: unread > 0 ? this.#mentionId(group, me) : null,
        trusted: member.trusted === 1,
        typing: this.#typingNames(task.id),
        updatedAt: new Date(last?.created_at ?? group.created_at).toISOString(),
      })
    }
    for (const invite of invites) {
      const row = db.groupMembers(invite.id).find((member) => member.role === 'owner')
      invite.inviter = row ? this.#name(row.user_id) : ''
    }
    return {
      groups: groups.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      invites: invites.sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    }
  }

  create(me: SessionUser, rawName: string, rawIds: string[]): { groupId: string; taskId: string } {
    const name = this.#groupName(rawName)
    const ids = [...new Set(rawIds.filter((id) => typeof id === 'string' && id !== me.id))]
    if (ids.length + 1 < GROUP_MIN_MEMBERS) throw new HttpError(400, 'invalid_input', '至少再拉一个好友')
    if (ids.length + 1 > GROUP_MAX_MEMBERS) throw new HttpError(400, 'invalid_input', `一个群最多 ${GROUP_MAX_MEMBERS} 人`)
    const members = ids.map((id) => {
      this.#deps.friends.requireInvitable(me.id, id)
      return this.#user(id)
    })
    const { groupId, taskId } = this.#deps.tasks.createGroup(me, name, members)
    this.#deps.analytics.track(me, 'group.created', {})
    const ownerName = me.displayName || me.username
    for (const member of members) {
      this.#deps.notify({
        userId: member.id,
        kind: 'group_invite',
        target: { type: 'group', groupId },
        title: `${ownerName} 拉你进群「${name}」`,
        body: '点开看看，点「加入」才进群。',
        taskId,
        groupId,
        actorId: me.id,
        dedupeKey: `group-invite:${groupId}`,
      })
    }
    return { groupId, taskId }
  }

  #faceCode(raw: unknown): string {
    const code = typeof raw === 'string' ? raw.trim() : ''
    if (!/^\d{4}$/.test(code)) throw new HttpError(400, 'invalid_input', '输入 4 位数字')
    return code
  }

  /**
   * The live window for the code, opened by the first person typing it. An
   * expired window is dropped: the same number then starts a fresh wait.
   */
  #faceWindow(me: string, raw: unknown): GroupCodeRow {
    const code = this.#faceCode(raw)
    const now = Date.now()
    const before = this.#deps.db.faceCode(code)
    if (before && before.expires_at <= now) this.#deps.db.dropFaceCode(code)
    const live = before?.expires_at !== undefined && before.expires_at > now ? before : undefined
    if (live) {
      this.#deps.db.touchFaceWaiter(code, me)
      return live
    }
    if (this.#deps.db.faceTries(me, now - FACE_CODE_TTL_MS) >= FACE_CODE_MAX_TRIES) {
      throw new HttpError(400, 'invalid_input', `10 分钟内最多试 ${FACE_CODE_MAX_TRIES} 个不同的数，歇一会儿再试`)
    }
    this.#deps.db.startFaceCode(code, now + FACE_CODE_TTL_MS)
    this.#deps.db.touchFaceWaiter(code, me)
    return this.#deps.db.faceCode(code)!
  }

  #faceView(window: GroupCodeRow, me: string): FaceCodeView {
    const group = window.group_id ? this.#deps.db.groupById(window.group_id) : undefined
    return {
      code: window.code,
      expiresAt: window.expires_at,
      groupId: group?.id ?? null,
      owner: group ? this.#name(group.owner_id) : null,
      full: group !== undefined && this.#deps.db.groupMembers(group.id, true).length >= GROUP_MAX_MEMBERS,
      members: this.#deps.db.faceWaiters(window.code).map((row) => ({
        userId: row.user_id,
        name: row.user.display_name.trim() || row.user.username,
        image: cardOf(this.#deps.db, row.user).image,
        me: row.user_id === me,
      })),
    }
  }

  faceInput(me: SessionUser, raw: unknown): FaceCodeView {
    this.#deps.db.pruneFaceCodes(Date.now())
    return this.#faceView(this.#faceWindow(me.id, raw), me.id)
  }

  facePoll(me: SessionUser, raw: unknown): FaceCodeView {
    const window = this.#deps.db.faceCode(this.#faceCode(raw))
    if (!window || window.expires_at <= Date.now()) throw new HttpError(404, 'expired', '这个数过期了，重新输入一个')
    return this.#faceView(window, me.id)
  }

  /** `X的群`, `X的群 2`, … so one person's two default groups stay apart. */
  #freeName(userId: string, base: string): string {
    const taken = new Set(this.#deps.db.listGroups(userId).map(({ group }) => group.name))
    for (let suffixNumber = 1; ; suffixNumber += 1) {
      const suffix = suffixNumber === 1 ? '' : ` ${suffixNumber}`
      const name = `${base.slice(0, GROUP_NAME_MAX - suffix.length)}${suffix}`
      if (!taken.has(name)) return name
    }
  }

  faceEnter(me: SessionUser, raw: unknown): { groupId: string } {
    const window = this.#faceWindow(me.id, raw)
    const group = window.group_id ? this.#deps.db.groupById(window.group_id) : undefined
    if (!group) {
      const base = `${me.displayName || me.username}的群`.replace(/[;:：\n]/g, '·').slice(0, GROUP_NAME_MAX)
      const created = this.#deps.tasks.createGroup(me, this.#freeName(me.id, base), [])
      this.#deps.db.setFaceCodeGroup(window.code, created.groupId)
      return { groupId: created.groupId }
    }
    if (this.#deps.db.groupMember(group.id, me.id)?.joined === 1) return { groupId: group.id }
    if (this.#deps.db.groupMembers(group.id, true).length >= GROUP_MAX_MEMBERS) throw new HttpError(400, 'group_full', '群满了，这个数进不去了')
    this.#deps.db.addGroupMember(group.id, me.id, 'member', true)
    this.#deps.analytics.track(me, 'group.joined', {})
    const task = this.#deps.db.task(group.task_id)
    if (task) this.#deps.db.markTaskRead(me.id, task.id)
    this.#deps.notify({
      userId: group.owner_id,
      kind: 'group_join',
      target: { type: 'group', groupId: group.id },
      title: `${me.displayName || me.username} 加入了「${group.name}」`,
      body: '可以在群里 @ 起来了。',
      taskId: group.task_id,
      groupId: group.id,
    })
    return { groupId: group.id }
  }

  /** Points one answer costs here; falls back to the site-wide group average. */
  #answerPoints(group: GroupRow): number {
    const taskId = group.task_id
    const localAnswers = (this.#deps.db.raw.prepare("SELECT COUNT(*) AS n FROM messages WHERE task_id = ? AND role = 'assistant' AND sender_id IS NOT NULL").get(taskId) as { n: number }).n
    const local = this.#deps.db.usageSumLike(`group:${group.id}`)
    if (localAnswers > 0 && local.input + local.cachedInput + local.output > 0) return this.#deps.quota.pointsOf(local) / localAnswers
    const siteAnswers = (this.#deps.db.raw.prepare("SELECT COUNT(*) AS n FROM messages m JOIN tasks t ON t.id = m.task_id WHERE t.kind = 'group' AND m.role = 'assistant' AND m.sender_id IS NOT NULL").get() as { n: number }).n
    const site = this.#deps.db.usageSumLike('group:%')
    return siteAnswers > 0 && site.input + site.cachedInput + site.output > 0 ? this.#deps.quota.pointsOf(site) / siteAnswers : 2
  }

  #tiers(points: number): number[] {
    const base = Math.max(5, Math.ceil(points * 3))
    const magnitude = 10 ** Math.floor(Math.log10(base))
    const nice = ([1, 2, 5, 10].find((step) => step * magnitude >= base) ?? 10) * magnitude
    return [...new Set([nice, nice * 2, nice * 5, nice * 10])].filter((value) => value <= 1_000)
  }

  #mentionView(groupId: string, kind: Mention['kind'], userId: string): GroupMentionView {
    const person = this.#deps.db.user(userId)
    if (!person) return { token: `${kind}:${userId}`, name: userId.slice(0, 8), agent: kind === 'lulu', gone: true }
    const owner = person.display_name.trim() || person.username
    const member = this.#deps.db.groupMember(groupId, userId)
    return {
      token: `${kind}:${userId}`,
      name: kind === 'lulu' ? luluLabel(owner, this.#deps.db.ensureAgent(userId).name) : owner,
      agent: kind === 'lulu',
      gone: member?.joined !== 1,
    }
  }

  #mentionViews(groupId: string, text: string): GroupMentionView[] {
    const out: GroupMentionView[] = []
    for (const match of text.matchAll(/@\[(user|lulu):([^\]]+)\]/g)) {
      const token = `${match[1]}:${match[2]}`
      if (out.some((row) => row.token === token)) continue
      const found = this.#mentionView(groupId, match[1] as Mention['kind'], match[2]!)
      if (found) out.push(found)
    }
    return out
  }

  view(me: string, groupId: string): GroupView {
    const db = this.#deps.db
    const { group, member } = this.#member(me, groupId)
    const joined = member.joined === 1
    const task = db.task(group.task_id)
    const readSeq = joined && task ? db.taskReadSeq(me, task.id) : 0
    const peersReadSeq = joined && task ? db.othersReadSeq(task.id, me) : 0
    const unread = joined && task ? db.unreadFor(task.id, readSeq, me, 'group') : { count: 0, first: undefined }
    const rows = joined && task ? db.messagesPage(task.id, 200) : []
    const recent = rows.slice(-200)
    const reactions = reactionsByMessage(db, recent.map((row) => row.id))
    const members = db.groupMembers(group.id).map((row) => {
      const person = db.user(row.user_id)
      const name = person ? person.display_name.trim() || person.username : row.user_id
      return {
        userId: row.user_id,
        name,
        username: person?.username ?? row.user_id,
        joined: row.joined === 1,
        code: `user:${row.user_id}`,
        agentName: luluLabel(name, person ? db.ensureAgent(row.user_id).name : ''),
        agentCode: `lulu:${row.user_id}`,
        image: person ? cardOf(db, person).image : null,
        owner: row.role === 'owner',
        me: row.user_id === me,
      }
    })
    const myRule = joined ? this.limit(me, group.name) : null
    const answerPoints = this.#answerPoints(group)
    const avgPoints = Math.max(0.1, Math.round(answerPoints * 100) / 100)
    return {
      id: group.id,
      taskId: group.task_id,
      name: group.name,
      ownerId: group.owner_id,
      owner: group.owner_id === me,
      joined,
      muted: group.muted === 1,
      trusted: member.trusted === 1,
      members,
      myLimit: myRule ? { points: myRule.points, action: myRule.action } : null,
      avgPoints,
      tiers: this.#tiers(avgPoints),
      typing: joined && task ? this.#typingNames(task.id) : [],
      messages: recent.map((row) => this.#message(me, group.id, row, reactions, peersReadSeq)),
      statusNotes: joined ? this.#deps.db.statusNotes(group.task_id) : [],
      readSeq,
      unread: unread.count,
      firstUnreadId: unread.first?.id ?? null,
      firstUnreadSeq: unread.first?.seq ?? null,
      peersReadSeq,
    }
  }

  async confirm(me: string, groupId: string, seq: number): Promise<{ readSeq: number }> {
    const { group, member } = this.#member(me, groupId)
    if (member.joined !== 1) throw new HttpError(403, 'forbidden', '还没进群')
    const task = this.#deps.db.task(group.task_id)
    if (!task) throw new HttpError(404, 'not_found', '群不见了')
    const before = this.#deps.db.taskReadSeq(me, task.id)
    this.#deps.db.markTaskRead(me, task.id, seq)
    const readSeq = this.#deps.db.taskReadSeq(me, task.id)
    if (readSeq > before) await this.#deps.tasks.emit(task.id, 'message.read', { taskId: task.id, readerId: me, seq: readSeq })
    return { readSeq }
  }

  /** Older messages for the unread jump, newest page before `seq`. */
  messagesPage(me: string, groupId: string, before?: number, limit = 100): GroupMessageView[] {
    const { group, member } = this.#member(me, groupId)
    if (member.joined !== 1) return []
    const task = this.#deps.db.task(group.task_id)
    if (!task) return []
    const peersReadSeq = this.#deps.db.othersReadSeq(task.id, me)
    const rows = this.#deps.db.messagesPage(task.id, limit, before)
    return rows.map((row) => this.#message(me, group.id, row, reactionsByMessage(this.#deps.db, rows.map((one) => one.id)), peersReadSeq))
  }

  join(me: SessionUser, groupId: string): { joined: true } {
    const { group, member } = this.#member(me.id, groupId)
    if (member.joined === 1) return { joined: true }
    this.#deps.db.markGroupJoined(group.id, me.id)
    const task = this.#deps.db.task(group.task_id)
    if (task) this.#deps.db.markTaskRead(me.id, task.id)
    this.#deps.notify({
      userId: group.owner_id,
      kind: 'group_join',
      target: { type: 'group', groupId },
      title: `${me.displayName || me.username} 加入了「${group.name}」`,
      body: '可以在群里 @ 起来了。',
      taskId: group.task_id,
      groupId,
    })
    return { joined: true }
  }

  leave(me: SessionUser, groupId: string, newOwnerId?: string): { dissolved: boolean } {
    const { group } = this.#joined(me.id, groupId)
    const owner = group.owner_id === me.id
    const remaining = this.#deps.db.groupMembers(group.id, true).filter((row) => row.user_id !== me.id)
    if (remaining.length === 0) {
      this.#deps.db.removeGroupMember(group.id, me.id)
      this.#dissolve(group)
      return { dissolved: true }
    }
    if (!owner) {
      this.#deps.db.removeGroupMember(group.id, me.id)
      this.#deps.notify({
        userId: group.owner_id,
        kind: 'group_leave',
        target: { type: 'group', groupId: group.id },
        title: `${me.displayName || me.username} 退出了「${group.name}」`,
        body: '群里少了个人。',
        taskId: group.task_id,
        groupId,
      })
      return { dissolved: false }
    }
    const chosen = newOwnerId ? remaining.find((row) => row.user_id === newOwnerId) : undefined
    if (newOwnerId && !chosen) throw new HttpError(400, 'invalid_input', '接群主的人不在群里')
    const name = me.displayName || me.username
    this.#deps.db.removeGroupMember(group.id, me.id)
    this.#handOver(group, (chosen ?? remaining[0]!).user_id, `${name} 退了群，群交给你。`)
    return { dissolved: false }
  }

  transfer(me: SessionUser, groupId: string, userId: string): { ownerId: string } {
    const { group } = this.#owner(me.id, groupId)
    const target = this.#deps.db.groupMember(group.id, userId)
    if (!target || target.joined !== 1 || userId === me.id) throw new HttpError(400, 'invalid_input', '选一个群里的其他人')
    this.#deps.db.setGroupOwner(group.id, userId)
    const task = this.#deps.db.task(group.task_id)
    if (task) this.#deps.db.title(task.id, group.name)
    const name = me.displayName || me.username
    this.#deps.notify({
      userId,
      kind: 'group_owner',
      target: { type: 'group', groupId: group.id },
      title: `你是「${group.name}」的群主了`,
      body: `${name} 把群主交给了你。`,
      taskId: group.task_id,
      groupId,
    })
    return { ownerId: userId }
  }

  #handOver(group: GroupRow, userId: string, body: string): void {
    this.#deps.db.setGroupOwner(group.id, userId)
    const task = this.#deps.db.task(group.task_id)
    if (task) this.#deps.db.title(task.id, group.name)
    this.#deps.notify({
      userId,
      kind: 'group_owner',
      target: { type: 'group', groupId: group.id },
      title: `你是「${group.name}」的群主了`,
      body,
      taskId: group.task_id,
      groupId: group.id,
    })
  }

  rename(me: SessionUser, groupId: string, rawName: string): { name: string } {
    const { group } = this.#owner(me.id, groupId)
    const name = this.#groupName(rawName)
    if (name === group.name) return { name }
    this.#deps.db.groupName(group.id, name)
    const task = this.#deps.db.task(group.task_id)
    if (task) this.#deps.db.title(task.id, name)
    // Rules are keyed by group name; move each member's line with the name.
    for (const row of this.#deps.db.groupMembers(group.id, true)) this.#renameRule(row.user_id, group.name, name)
    for (const row of this.#deps.db.groupMembers(group.id, false)) {
      this.#deps.ping(row.user_id)
      if (row.joined !== 1 || row.user_id === me.id) continue
      this.#deps.notify({
        userId: row.user_id,
        kind: 'group_rename',
        target: { type: 'group', groupId: group.id },
        title: `群名改成了「${name}」`,
        body: `${me.displayName || me.username} 改了群名。`,
        taskId: group.task_id,
        groupId: group.id,
      })
    }
    return { name }
  }

  addMember(me: SessionUser, groupId: string, userId: string): { added: true } {
    const { group } = this.#owner(me.id, groupId)
    if (this.#deps.db.groupMember(group.id, userId)) throw new HttpError(409, 'conflict', '已经在群里了')
    this.#deps.friends.requireInvitable(me.id, userId)
    const peer = this.#user(userId)
    if (this.#deps.db.groupMembers(group.id).length >= GROUP_MAX_MEMBERS) throw new HttpError(400, 'invalid_input', `一个群最多 ${GROUP_MAX_MEMBERS} 人`)
    this.#deps.db.addGroupMember(group.id, peer.id, 'member', false)
    this.#deps.notify({
      userId: peer.id,
      kind: 'group_invite',
      target: { type: 'group', groupId: group.id },
      title: `${me.displayName || me.username} 拉你进群「${group.name}」`,
      body: '点开看看，点「加入」才进群。',
      taskId: group.task_id,
      groupId,
      actorId: me.id,
      dedupeKey: `group-invite:${group.id}`,
    })
    return { added: true }
  }

  removeMember(me: SessionUser, groupId: string, userId: string): { removed: true } {
    const { group } = this.#owner(me.id, groupId)
    if (userId === group.owner_id) throw new HttpError(400, 'invalid_input', '群主退群请用「退群」')
    const member = this.#deps.db.groupMember(group.id, userId)
    if (!member) throw new HttpError(404, 'not_found', '不在群里')
    this.#deps.db.removeGroupMember(group.id, userId)
    this.#deps.notify({
      userId,
      kind: 'group_removed',
      target: { type: 'messages' },
      title: `你不在「${group.name}」里了`,
      body: `${me.displayName || me.username} 把你移出了群。`,
      taskId: group.task_id,
      groupId,
    })
    return { removed: true }
  }

  setTrusted(me: string, groupId: string, trusted: boolean): { trusted: boolean } {
    const { group } = this.#joined(me, groupId)
    this.#deps.db.setGroupMemberTrusted(group.id, me, trusted)
    return { trusted }
  }

  setMuted(me: SessionUser, groupId: string, muted: boolean): { muted: boolean; stopped: boolean } {
    const { group } = this.#joined(me.id, groupId)
    this.#deps.db.setGroupMuted(group.id, muted)
    const stopped = muted ? this.#deps.tasks.groupMute(group).stopped : false
    this.#deps.notify({
      userId: group.owner_id,
      kind: 'group_mute',
      target: { type: 'group', groupId: group.id },
      title: `「${group.name}」${muted ? '静音了' : '取消了静音'}`,
      body: `${me.displayName || me.username} ${muted ? '把群里所有 AI 关了' : '重新叫得起噜噜了'}。`,
      taskId: group.task_id,
      groupId,
      dedupeKey: `group-mute:${group.id}`,
    })
    return { muted, stopped }
  }

  async send(me: SessionUser, groupId: string, text: string, attachments?: string[], clientId?: string, typing?: boolean): Promise<{ mentions: number; muted: boolean; messageId: string; duplicate?: boolean }> {
    const { group } = this.#joined(me.id, groupId)
    const raw = text.trim()
    if (raw === '' && (attachments?.length ?? 0) === 0) throw new HttpError(400, 'invalid_input', '说点什么')
    if (raw.length > GROUP_MAX_CHARS) throw new HttpError(400, 'invalid_input', `一条最多 ${GROUP_MAX_CHARS} 字`)
    this.#rate(me.id, group.id)
    const mentions = this.mentions(group.id, raw)
    const result = await this.#deps.tasks.groupSay(group, me, raw, mentions.map((row) => row.userId), attachments, clientId, typing)
    if (result.duplicate) return { mentions: result.mentions.length, muted: false, messageId: result.messageId, duplicate: true }
    this.#deps.analytics.track(me, 'message.sent', { kind: 'group', chars: raw.length })
    return { mentions: result.mentions.length, muted: result.muted, messageId: result.messageId }
  }

  /**
   * `@[user:id]` / `@[lulu:id]` tokens plus, for people typing by hand, plain
   * display names. Only joined members count, first mention of a person wins.
   */
  mentions(groupId: string, text: string, options: { codesOnly?: boolean; cap?: boolean; members?: Map<string, UserRow> } = {}): Mention[] {
    const members = options.members ?? new Map<string, UserRow>()
    if (options.members === undefined) {
      for (const row of this.#deps.db.groupMembers(groupId, true)) {
        const person = this.#deps.db.user(row.user_id)
        if (person) members.set(person.id, person)
      }
    }
    const out: Mention[] = []
    const add = (kind: Mention['kind'], userId: string): void => {
      if (members.has(userId) && !out.some((row) => row.userId === userId)) out.push({ kind, userId })
    }
    for (const match of text.matchAll(/@\[(user|lulu):([^\]]+)\]/g)) add(match[1] as Mention['kind'], match[2]!)
    if (options.codesOnly !== true) {
      const plain = text.replace(/@\[(?:user|lulu):[^\]]+\]/g, ' ')
      for (const match of plain.matchAll(/@([^\s@，。,.!?！？:：]{1,40})/g)) {
        const token = match[1]!
        const hit = [...members.values()]
          .map((row) => ({ row, keys: [row.display_name.trim(), row.username, this.#deps.db.ensureAgent(row.id).name].filter((key) => key !== '') }))
          .filter((item) => item.keys.some((key) => token === key || token.startsWith(key)))
          .sort((a, b) => Math.max(...b.keys.map((key) => key.length)) - Math.max(...a.keys.map((key) => key.length)))[0]
        if (hit) add('lulu', hit.row.id)
      }
    }
    if (options.cap !== false && out.length > GROUP_MAX_MENTIONS) throw new HttpError(400, 'too_many_mentions', `一次最多叫 ${GROUP_MAX_MENTIONS} 只噜噜`)
    return out
  }

  /** The viewer's own day cap for this group, read from the shared rule text. */
  limit(me: string, groupName: string): { points: number; action: 'pause' | 'remind' } | null {
    const rule = this.#deps.quota.rules(me).find((row) => row.scope === 'group' && row.name === groupName && row.period === 'day')
    return rule ? { points: rule.points, action: rule.action } : null
  }

  limits(me: string, groupId: string): GroupLimitsPayload {
    const { group } = this.#joined(me, groupId)
    const rule = this.limit(me, group.name)
    return { points: rule?.points ?? null, defaultPoints: this.#deps.config.defaultGroupPoints, action: rule?.action ?? 'pause', text: this.#deps.quota.text(me) }
  }

  /** Slider write: replaces only the day segment of this group's line. */
  setLimit(me: SessionUser, groupId: string, points: number | null, userAgent: string): GroupLimitsPayload {
    const { group } = this.#joined(me.id, groupId)
    if (points !== null && (!Number.isSafeInteger(points) || points <= 0)) throw new HttpError(400, 'invalid_input', '点数要是正整数')
    const before = this.#deps.quota.text(me.id)
    const next = writeDayRule(before, '群', group.name, points)
    const parsed = parseLimits(next)
    if (parsed.errors.length > 0) throw new HttpError(400, 'invalid_input', parsed.errors.map((error) => `第 ${error.line} 处：${error.message}`).join('\n'))
    this.#deps.quota.save(me.id, next, userAgent)
    return this.limits(me.id, groupId)
  }

  #renameRule(userId: string, from: string, to: string): void {
    const text = this.#deps.quota.text(userId)
    if (!text.includes(`群: ${from}`) && !text.includes(`群:${from}`)) return
    if (parseLimits(text).rules.some((rule) => rule.scope === 'group' && rule.name === to)) return
    const next = text
      .split('\n')
      .map((line) => line.split(';').map((part) => part.replace(/^(\s*群\s*:\s*)(.+?)(\s*):/, (all, head: string, name: string, tail: string) => (name.trim() === from ? `${head}${to}${tail}:` : all))).join(';'))
      .join('\n')
    this.#deps.quota.save(userId, next, '群改名')
  }

  #dissolve(group: GroupRow): void {
    const task = this.#deps.db.task(group.task_id)
    this.#deps.db.deleteGroup(group.id)
    if (!task) return
    void rm(this.#deps.paths.task(task.user_id, task.id), { recursive: true, force: true })
    this.#deps.db.hardDeleteTask(task.id)
  }
}
