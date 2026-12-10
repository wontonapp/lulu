import { generateText } from 'ai'

import { agentLabel, type DmMessageView, type DmView, type MessageReactionView, type NotificationTarget } from '@cellar/shared'

import { toSessionUser, type SessionUser } from '../auth.js'
import type { Db, DmRow, MessageRow, UserRow } from '../db.js'
import type { ApiConfig } from '../config.js'
import type { ModelService } from '../models/service.js'
import { modelFor } from '../magpie.js'
import type { UsageLedger } from '../usage.js'
import { periodLabel, type QuotaCheck, type QuotaService } from '../quota.js'
import { reactionsByMessage } from '../reactions.js'
import { HttpError, type TaskManager } from '../tasks.js'
import { cardOf } from './card.js'
import { DM_MAX_CHARS, DM_PER_MINUTE } from './constants.js'
import type { Friends } from './service.js'
import type { Analytics } from '../analytics/service.js'

export interface DmDeps {
  db: Db
  analytics: Analytics
  tasks: TaskManager
  friends: Friends
  usage: UsageLedger
  quota: QuotaService
  models?: ModelService
  config: ApiConfig
  isViewing(taskId: string, userId: string): boolean
  notify(input: { userId: string; kind: string; title: string; body: string; target: NotificationTarget; taskId?: string; dmId?: string; dedupeKey?: string; actorId?: string }): void
}

/** Friend chats over a task: messages, handover, ask-human and draft replies. */
export class Dms {
  readonly #deps: DmDeps
  readonly #sent = new Map<string, number[]>()

  constructor(deps: DmDeps) {
    this.#deps = deps
  }

  #rate(me: string, dmId: string): void {
    const key = `${dmId}\n${me}`
    const now = Date.now()
    const kept = (this.#sent.get(key) ?? []).filter((at) => at > now - 60_000)
    if (kept.length >= DM_PER_MINUTE) throw new HttpError(429, 'rate_limited', `一分钟最多 ${DM_PER_MINUTE} 条，歇一下`)
    kept.push(now)
    this.#sent.set(key, kept)
  }

  /** Given the task id (the web route), the DM and its other participant. */
  byTask(me: string, taskId: string): DmRow & { peerId: string } {
    const dm = this.#deps.db.dmByTask(taskId)
    const member = dm ? this.#deps.db.dmMember(dm.id, me) : undefined
    if (!dm || !member) throw new HttpError(404, 'not_found', '私聊不存在')
    return { ...dm, peerId: member.peer_id }
  }

  #peer(dm: DmRow & { peerId: string }, me: string) {
    return this.#deps.friends.requireFriends(me, dm.peerId)
  }

  /** Opens (or creates) the thread with a contact. */
  open(me: SessionUser, peerId: string): { dmId: string; taskId: string } {
    this.#deps.friends.requireFriends(me.id, peerId)
    const existing = this.#deps.db.dmBetween(me.id, peerId)
    if (existing) return { dmId: existing.id, taskId: existing.task_id }
    const peer = this.#deps.db.user(peerId)!
    return this.#deps.tasks.createDm(me, toSessionUser(peer))
  }

  /** Sidebar list: one row per friend with a thread, latest message first. */
  list(me: string) {
    const db = this.#deps.db
    const rows = db.listDms(me)
      .filter(({ peer }) => db.contact(me, peer.id)?.status === 'accepted')
      .map(({ dm, peer, member }) => {
      const task = db.task(dm.task_id)
      const last = task ? db.lastRenderableMessage(task.id) : undefined
      const unread = task ? db.unreadFor(task.id, db.taskReadSeq(me, task.id), me, 'dm').count : 0
      return {
        id: dm.id,
        taskId: dm.task_id,
        peer: { userId: peer.id, name: peer.display_name.trim() || peer.username, image: cardOf(db, peer).image },
        lastMessage: last?.text.trim().slice(0, 80) || null,
        unread,
        takeover: member.takeover_until > Date.now(),
        typing: this.#deps.tasks.busy(dm.task_id),
        updatedAt: new Date(last?.created_at ?? dm.created_at).toISOString(),
      }
    })
    return { dms: rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) }
  }

  view(me: string, taskId: string): DmView {
    const db = this.#deps.db
    const dm = this.byTask(me, taskId)
    const peer = this.#peer(dm, me)
    const member = db.dmMember(dm.id, me)!
    const peerMember = db.dmMember(dm.id, peer.id)
    if (member.takeover_until > 0 && member.takeover_until <= Date.now()) db.setDmTakeover(dm.id, me, 0)
    const readSeq = db.taskReadSeq(me, taskId)
    const unread = db.unreadFor(taskId, readSeq, me, 'dm')
    const rows = db.messagesPage(taskId, 200)
    const recent = rows.slice(-200)
    const reactions = reactionsByMessage(db, recent.map((row) => row.id))
    const peerReadSeq = db.othersReadSeq(taskId, me)
    return {
      id: dm.id,
      taskId,
      peer: { userId: peer.id, name: peer.display_name.trim() || peer.username, username: peer.username, image: cardOf(db, peer).image, humanButton: peer.human_button },
      takeoverUntil: Math.max(0, member.takeover_until),
      humanAsked: member.human_asked === 1,
      peerTakeoverUntil: Math.max(0, peerMember?.takeover_until ?? 0),
      peerTakeover: (peerMember?.takeover_until ?? 0) > Date.now(),
      introSeen: member.intro_seen === 1,
      mayAskHuman: this.#deps.friends.mayAskHuman(peer, me),
      trusted: db.contact(me, peer.id)?.trusted === 1,
      typing: this.#deps.tasks.busy(taskId),
      typingName: (() => {
        const agent = this.#deps.tasks.typingAgent(taskId)
        if (!agent) return null
        const who = agent === me ? this.#deps.db.user(me)?.display_name || me : peer.display_name.trim() || peer.username
        return agentLabel(who)
      })(),
      statusNotes: db.statusNotes(taskId),
      readSeq,
      peerReadSeq,
      unread: unread.count,
      firstUnreadId: unread.first?.id ?? null,
      firstUnreadSeq: unread.first?.seq ?? null,
      messages: recent.map((row) => this.#message(me, peer, row, reactions, peerReadSeq)),
    }
  }

  async confirm(me: string, taskId: string, seq: number): Promise<{ readSeq: number }> {
    const dm = this.byTask(me, taskId)
    const before = this.#deps.db.taskReadSeq(me, dm.task_id)
    this.#deps.db.markTaskRead(me, dm.task_id, seq)
    const readSeq = this.#deps.db.taskReadSeq(me, dm.task_id)
    if (readSeq > before) await this.#deps.tasks.emit(dm.task_id, 'message.read', { taskId: dm.task_id, readerId: me, seq: readSeq })
    return { readSeq }
  }

  /** Older messages for the unread jump, newest page before `seq`. */
  messagesPage(me: string, taskId: string, before?: number, limit = 100): DmMessageView[] {
    const dm = this.byTask(me, taskId)
    const peer = this.#peer(dm, me)
    const rows = this.#deps.db.messagesPage(taskId, limit, before)
    const readSeq = this.#deps.db.othersReadSeq(taskId, me)
    return rows.map((row) => this.#message(me, peer, row, reactionsByMessage(this.#deps.db, rows.map((one) => one.id)), readSeq))
  }

  #message(me: string, peer: UserRow, row: MessageRow, reactions: Map<string, MessageReactionView[]>, readSeq: number): DmMessageView {
    const mine = row.sender_id === me
    return {
      id: row.id,
      clientId: mine && row.role === 'user' ? row.client_id : null,
      seq: row.seq,
      read: mine && row.seq <= readSeq,
      role: row.role === 'assistant' ? 'assistant' : 'user',
      text: row.text,
      notice: row.notice,
      noticeArg: row.notice_arg,
      attachments: JSON.parse(row.attachments) as string[],
      createdAt: new Date(row.created_at).toISOString(),
      mine,
      agent: row.role === 'assistant' && row.sender_id !== null,
      agentName: row.role !== 'assistant' ? null : agentLabel(row.sender_id === me ? this.#deps.db.user(me)?.display_name || me : peer.display_name.trim() || peer.username),
      reactions: reactions.get(row.id) ?? [],
    }
  }

  markIntroSeen(me: string, taskId: string): void {
    const dm = this.byTask(me, taskId)
    this.#deps.db.markDmIntroSeen(dm.id, me)
  }

  async send(me: SessionUser, taskId: string, text: string, attachments?: string[], clientId?: string, typing?: boolean): Promise<{ mode: string; messageId: string; duplicate?: boolean }> {
    const raw = text.trim()
    if (raw === '' && (attachments?.length ?? 0) === 0) throw new HttpError(400, 'invalid_input', '说点什么')
    if (raw.length > DM_MAX_CHARS) throw new HttpError(400, 'invalid_input', `一条最多 ${DM_MAX_CHARS} 字`)
    const dm = this.byTask(me.id, taskId)
    const peer = this.#peer(dm, me.id)
    this.#rate(me.id, dm.id)
    const db = this.#deps.db
    // A retry after a lost response must not charge quota or ring twice.
    if (clientId) {
      const existing = db.messageByClient(taskId, me.id, clientId)
      if (existing) return { mode: 'held', messageId: existing.id, duplicate: true }
    }
    db.setDmHumanAsked(dm.id, peer.id, false)
    const zone = peer.pref_timezone || this.#deps.config.defaultTimezone
    // The answering Agent is the peer's; its cap is charged to the peer, so
    // check with the peer as the account and me as the friend scope.
    const friend = { kind: 'friend' as const, id: me.id, name: me.displayName || me.username }
    const gate = this.#deps.quota.checks(peer.id, zone, Math.ceil(raw.length / 2.5 + 800), Date.now(), friend)
    for (const check of gate.reminded) this.#quotaNotice(dm, peer.id, me, taskId, check, 'remind')
    const paused = gate.paused[0]
    const { mode, roundId, messageId, duplicate } = await this.#deps.tasks.dmSay(dm, me, raw, attachments, !paused, clientId, typing)
    if (duplicate) return { mode, messageId, duplicate: true }
    this.#deps.analytics.track(me, 'message.sent', { kind: 'dm', chars: raw.length })
    if (paused) {
      await this.#deps.tasks.dmNotice(taskId, dm.id, this.#quotaReply(paused, zone), roundId, peer.id)
      this.#quotaNotice(dm, peer.id, me, taskId, paused, 'pause')
    }
    const watching = this.#deps.isViewing(taskId, peer.id) || db.taskReadAt(peer.id, taskId) > Date.now() - 60_000
    if (!watching) {
      const senderName = me.displayName || me.username
      this.#deps.notify({
        userId: peer.id,
        kind: 'dm_message',
        target: { type: 'dm', taskId },
        title: `${senderName} 发来私聊`,
        body: raw.slice(0, 120),
        taskId,
        dmId: dm.id,
        actorId: me.id,
        dedupeKey: `dm:${dm.id}`,
      })
    }
    return { mode, messageId }
  }

  #quotaReply(check: QuotaCheck, zone: string): string {
    const reset = new Date(check.resetsAt).toLocaleString('zh-CN', { timeZone: zone, hour12: false })
    return `${check.rule.period === 'hour' ? '这一小时' : check.rule.period === 'week' ? '这周' : '今天'}的额度用完了（${check.rule.name}：${check.limit} 点/${periodLabel(check.rule.period)}），${reset} 再继续。我已经告诉主人了。`
  }

  /** One bell row per rule and window, on the owner's side. */
  #quotaNotice(dm: DmRow, ownerId: string, sender: SessionUser, taskId: string, check: QuotaCheck, kind: 'pause' | 'remind'): void {
    if (!this.#deps.db.markUsageAlert(ownerId, check.rule.key, check.rule.period, check.resetsAt - 1)) return
    const agent = this.#deps.db.ensureAgent(ownerId)
    const reset = new Date(check.resetsAt).toLocaleString('zh-CN', { timeZone: this.#deps.db.user(ownerId)?.pref_timezone || this.#deps.config.defaultTimezone, hour12: false })
    const name = sender.displayName || sender.username
    this.#deps.notify({
      userId: ownerId,
      kind: kind === 'pause' ? 'dm_quota' : 'dm_quota_remind',
      target: { type: 'quota' },
      title: kind === 'pause' ? `${agent.name} 的好友额度用完了` : `好友额度到了上限，还在回`,
      body: `和 ${name} 的私聊到了「${check.rule.name}」${check.limit} 点/${periodLabel(check.rule.period)}，${reset} ${kind === 'pause' ? '恢复' : '重置'}。`,
      taskId,
      dmId: dm.id,
      dedupeKey: `dm-quota:${dm.id}:${check.rule.key}:${check.resetsAt}`,
    })
  }

  handback(me: SessionUser, taskId: string): { started: boolean } {
    const dm = this.byTask(me.id, taskId)
    this.#peer(dm, me.id)
    this.#deps.db.setDmHumanAsked(dm.id, me.id, false)
    this.#deps.db.setDmHumanAsked(dm.id, this.#peer(dm, me.id).id, false)
    return { started: this.#deps.tasks.dmHandback(dm, me) }
  }

  /** The friend asks for the human; the owner's Agent stops and the bell rings. */
  askHuman(me: SessionUser, taskId: string): { stopped: boolean } {
    const dm = this.byTask(me.id, taskId)
    const owner = this.#peer(dm, me.id)
    if (!this.#deps.friends.mayAskHuman(owner, me.id)) throw new HttpError(403, 'forbidden', '主人现在不接私聊')
    const stopped = this.#deps.tasks.dmStopAgent(dm, owner.id)
    this.#deps.db.setDmHumanAsked(dm.id, me.id, true)
    this.#deps.tasks.dmAsked(dm, owner.id)
    const name = me.displayName || me.username
    this.#deps.notify({
      userId: owner.id,
      kind: 'dm_ask_human',
      target: { type: 'dm', taskId },
      title: `${name} 想找你本人聊`,
      body: stopped ? '你的噜噜已经停下，回一句就接上了。' : '打开私聊回一句吧。',
      taskId,
      dmId: dm.id,
    })
    return { stopped }
  }

  /** "让 Agent 帮我拟一句": one call, returned for the owner to edit and send. */
  async draft(me: SessionUser, taskId: string): Promise<{ text: string }> {
    const db = this.#deps.db
    const dm = this.byTask(me.id, taskId)
    const peer = this.#peer(dm, me.id)
    const rows = db.messages(taskId).slice(-20)
    const transcript = rows.map((row) => {
      const who = row.role === 'assistant' ? `${peer.display_name || peer.username}的噜噜` : row.sender_id === me.id ? '我' : peer.display_name || peer.username
      return `${who}：${row.text}`
    })
    const target = modelFor({ config: this.#deps.config, ...(this.#deps.models ? { models: this.#deps.models } : {}) }, me.id, 'draft')
    const system = '你在帮主人在好友私聊里拟一句回复。只输出这一句话本身：口语、简短、可以直接发，不要引号、不要解释。'
    const prompt = `对方是「${peer.display_name || peer.username}」。最近的对话：\n${transcript.join('\n')}\n\n拟一句主人现在会发的回复。`
    const result = await generateText({
      model: target.languageModel,
      system,
      prompt,
      maxOutputTokens: 300,
      maxRetries: 1,
      abortSignal: AbortSignal.timeout(Math.min(this.#deps.config.modelTimeoutMs, 60_000)),
    })
    const text = result.text.trim().slice(0, DM_MAX_CHARS)
    if (text === '') throw new HttpError(502, 'upstream_unavailable', '模型没给回复，再试一次')
    const reported = (result.usage.inputTokens ?? 0) + (result.usage.outputTokens ?? 0) > 0
    this.#deps.usage.record({
      userId: me.id,
      scope: `friend:${peer.id}`,
      purpose: 'chat',
      source: target.source,
      inputTokens: reported ? result.usage.inputTokens ?? 0 : Math.ceil((system.length + prompt.length) / 2.5),
      cachedInputTokens: result.usage.inputTokenDetails.cacheReadTokens ?? 0,
      outputTokens: reported ? result.usage.outputTokens ?? 0 : Math.ceil(result.text.length / 2.5),
      estimated: !reported,
      taskId,
    })
    return { text }
  }
}

