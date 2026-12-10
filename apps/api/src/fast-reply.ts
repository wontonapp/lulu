import { randomUUID } from 'node:crypto'

import type { ModelMessage } from 'ai'
import type { UsageScope } from '@cellar/shared'

import { quickStream } from './agent.js'
import { modelFor } from './magpie.js'
import type { ApiConfig } from './config.js'
import type { Db, TaskRow, UserRow } from './db.js'
import type { Metrics } from './metrics.js'
import type { ModelService } from './models/service.js'
import type { Outbound } from './outbound/service.js'
import { DEFAULT_PERSONA } from './profile.js'
import { periodLabel, type QuotaService } from './quota.js'
import type { UsageLedger } from './usage.js'
import type { Analytics } from './analytics/service.js'
import type { Pending } from './tasks.js'

export const FAST_INTENTS = ['answered', 'steer', 'stop', 'new_work'] as const
export type FastIntent = (typeof FAST_INTENTS)[number]

export interface FastState {
  intent?: FastIntent
  text: string
}

export interface FastTurn {
  agentUser: UserRow
  stop(reason: string): void
  activity(): string | null
  toolTiming(): { name: string; elapsedMs: number; remainingMs: number | null } | null
  msUntilAway(): number
  awayFromStep(): boolean
  signal: AbortSignal
  lastProgressAt(): number
}

interface Active {
  ids: string[]
  lines: string[]
  bubbleId: string
  controller: AbortController
  timer: NodeJS.Timeout | undefined
  state: FastState
  started: boolean
  ended: boolean
}

interface FastReplyDeps {
  db: Db
  config: ApiConfig
  usage: UsageLedger
  quota: QuotaService
  metrics: Metrics
  analytics: Analytics
  models?: ModelService
  outbound: Outbound
  emit(taskId: string, kind: 'message.assistant' | 'task.token' | 'message.bubble' | 'log', payload: Record<string, unknown>): Promise<unknown>
  dispatch(task: TaskRow, user: UserRow, roundId: string, title: string, prompt: string): Promise<unknown>
}

function messageKind(task: TaskRow): 'main' | 'side' | 'task' | 'dm' | 'group' | 'cobuild' {
  return task.kind === 'friend' ? 'dm' : task.kind
}

const HEADER = /^\s*\[\[(answered|steer|stop|new_work)\]\]/
const HEADER_BYTES = 32
const HISTORY_ROWS = 12
const HISTORY_CHARS = 400

/**
 * Answers the newest message while the main loop is stuck in a step. One call
 * per task and Agent at a time; the result also tells the loop what to do with it.
 */
export class FastReply {
  readonly #deps: FastReplyDeps
  readonly #active = new Map<string, Active>()
  readonly #waiting = new Map<string, { user: UserRow; ids: string[]; lines: string[]; turn: FastTurn; state: FastState }>()

  constructor(deps: FastReplyDeps) {
    this.#deps = deps
  }

  /** One foreground slot per task and Agent: a group runs several at once. */
  #key(taskId: string, agentId: string): string {
    return `${taskId}:${agentId}`
  }

  #activesOf(taskId: string): [string, Active][] {
    const prefix = `${taskId}:`
    return [...this.#active].filter(([key]) => key.startsWith(prefix))
  }

  stateOf(taskId: string, messageId: string): FastState | undefined {
    for (const [, active] of this.#activesOf(taskId)) if (active.ids.includes(messageId)) return active.state
    for (const [key, waiting] of this.#waiting) if (key.startsWith(`${taskId}:`) && waiting.ids.includes(messageId)) return waiting.state
    return undefined
  }

  cancelUnstarted(taskId: string, messageId: string): void {
    for (const [key, active] of this.#activesOf(taskId)) {
      if (!active.ids.includes(messageId) || active.state.intent !== undefined) continue
      clearTimeout(active.timer)
      active.controller.abort()
      this.#waiting.delete(key)
    }
  }

  /** The turn is over: keep a reply that is already typing, drop the rest. */
  windDown(taskId: string): void {
    for (const [key, active] of this.#activesOf(taskId)) {
      clearTimeout(active.timer)
      if (active.state.intent === undefined) active.controller.abort()
      this.#waiting.delete(key)
    }
  }

  stopAll(taskId: string): void {
    for (const [key, active] of this.#activesOf(taskId)) {
      clearTimeout(active.timer)
      active.controller.abort()
      this.#waiting.delete(key)
    }
  }

  /**
   * Schedules one reply. It waits for the two-second gap, then checks again:
   * the step may have ended first, in which case the loop answers by itself.
   */
  schedule(task: TaskRow, user: UserRow, messageId: string, turn: FastTurn, entry: Pending): void {
    entry.fast ??= { text: '' }
    const text = this.#deps.db.message(messageId)?.text ?? ''
    const key = this.#key(task.id, user.id)
    const existing = this.#active.get(key)
    if (existing) {
      if (existing.ids.includes(messageId)) return
      existing.ids.push(messageId)
      existing.lines.push(text)
      entry.fast = existing.state
      // One line did not go out yet: start over so both are answered together.
      if (existing.state.intent === undefined || !existing.started) {
        clearTimeout(existing.timer)
        existing.controller.abort()
        this.#start(task, user, key, [...existing.ids], [...existing.lines], turn, existing.state)
        return
      }
      const waiting = this.#waiting.get(key)
      if (waiting) {
        waiting.ids.push(messageId)
        waiting.lines.push(text)
        entry.fast = waiting.state
      } else {
        const state: FastState = { text: '' }
        entry.fast = state
        this.#waiting.set(key, { user, ids: [messageId], lines: [text], turn, state })
      }
      return
    }
    this.#start(task, user, key, [messageId], [text], turn, entry.fast)
  }

  #start(task: TaskRow, user: UserRow, key: string, ids: string[], lines: string[], turn: FastTurn, state: FastState): void {
    const active: Active = {
      ids,
      lines,
      bubbleId: randomUUID(),
      controller: new AbortController(),
      timer: undefined,
      state,
      started: false,
      ended: false,
    }
    this.#active.set(key, active)
    const arm = (delay: number): void => {
      active.timer = setTimeout(() => {
        if (turn.signal.aborted || active.controller.signal.aborted) {
          if (this.#active.get(key) === active) this.#active.delete(key)
          return
        }
        // The step moved under us (a tool started, a stream resumed): try again.
        if (!turn.awayFromStep()) {
          arm(300)
          return
        }
        void this.#run(task, user, key, lines, ids, turn, active).catch(() => undefined)
      }, delay)
      active.timer.unref()
    }
    arm(turn.msUntilAway())
  }

  async #run(task: TaskRow, user: UserRow, key: string, lines: string[], ids: string[], turn: FastTurn, active: Active): Promise<void> {
    const deps = this.#deps
    const row = deps.db.message(ids.at(-1) ?? '')
    if (!row) {
      if (this.#active.get(key) === active) this.#active.delete(key)
      return
    }
    const roundId = row.round_id ?? ''
    const visitor = task.kind === 'friend' || task.kind === 'group'
    const owner = visitor ? turn.agentUser.id : task.user_id
    // The same scopes the full turn charges: the friend opposite the answering
    // Agent and the group itself, never the task creator's id.
    const dm = task.kind === 'friend' ? deps.db.dmByTask(task.id) : undefined
    const peerId = dm ? deps.db.dmPeer(dm.id, turn.agentUser.id) ?? '' : ''
    const group = task.kind === 'group' ? deps.db.groupByTask(task.id) : undefined
    const scope: UsageScope = peerId !== '' ? `friend:${peerId}` : group ? `group:${group.id}` : 'self'
    const messageIdOut = randomUUID()
    const bubbleId = active.bubbleId
    // Chunks arrive as fast as the stream; writes stay in order and the end
    // marker waits for the last of them.
    let writing: Promise<void> = Promise.resolve()
    const say = (text: string): Promise<void> => {
      if (text === '') return writing
      writing = writing.then(async () => {
        active.state.text += text
      if (!active.started) {
        deps.analytics.track({ id: task.user_id }, 'chat.first_token', { kind: messageKind(task), ms: Date.now() - row.created_at })
        active.started = true
        deps.db.addMessage({ id: messageIdOut, taskId: task.id, role: 'assistant', text: '', ...(roundId ? { roundId } : {}), seq: deps.db.nextMessageSeq(task.id), senderId: turn.agentUser.id })
        // The bubble is what history renders; without it the line is invisible after a reload.
        if (roundId !== '') deps.db.addBubble({ id: bubbleId, roundId, taskId: task.id, type: 'text', text: '' })
        await deps.emit(task.id, 'message.assistant', { taskId: task.id, messageId: messageIdOut, state: 'start' })
      }
        deps.db.appendMessageText(messageIdOut, text)
        if (roundId !== '') deps.db.updateBubble(bubbleId, active.state.text)
        await deps.emit(task.id, 'task.token', { taskId: task.id, messageId: messageIdOut, text })
      })
      return writing
    }
    try {
      const paused = this.#paused(task, owner, row.text)
      if (paused) {
        active.state.intent = 'answered'
        await say(paused)
        await writing
        await this.#finish(task.id, messageIdOut, active)
        return
      }
      const target = modelFor({ config: deps.config, ...(deps.models ? { models: deps.models } : {}) }, turn.agentUser.id, 'agent')
      let head = ''
      let intent: FastIntent | undefined
      const onText = (chunk: string): void => {
        if (intent !== undefined) {
          // Some relays repeat the header on the body's first chunk.
          const late = HEADER.exec(chunk)
          void say(late ? chunk.slice(late[0].length).replace(/^\s*\n?/, '') : chunk)
          return
        }
        head += chunk
        const hit = HEADER.exec(head)
        if (hit) {
          const parsed = (hit[1] ?? 'answered') as FastIntent
          // Visitors have no work cards, so a stray new_work is just an answer.
          intent = parsed === 'new_work' && visitor ? 'answered' : parsed
          active.state.intent = intent
          if (intent === 'stop') turn.stop('用户叫停')
          const rest = head.slice(hit[0].length).replace(/^\s*\n?/, '')
          head = ''
          if (rest !== '') void say(rest)
          return
        }
        if (head.includes('\n') || head.length > HEADER_BYTES) {
          intent = 'answered'
          active.state.intent = intent
          void say(head)
          head = ''
        }
      }
      const asked = lines.length === 1
        ? `用户这条：${lines[0]!.length > 400 ? `${lines[0]!.slice(0, 400)}…` : lines[0]}`
        : `用户连着发了这几条，一起回：\n${lines.map((line) => `- ${line.slice(0, 300)}`).join('\n')}`
      const messages = this.#history(task, row.id)
      const tail = `\n\n## 现在\n${this.#now(turn)}`
      const last = messages.at(-1)
      if (last?.role === 'user' && typeof last.content === 'string') last.content = `${last.content}${tail}\n\n${asked}`
      else messages.push({ role: 'user', content: `${asked}${tail}` })
      const { usage } = await quickStream({
        deps: { config: deps.config },
        model: target,
        system: this.#system(task, turn),
        messages,
        signal: active.controller.signal,
        onText,
      })
      if (intent === undefined) {
        // Nothing parseable came back: whatever arrived is the answer.
        if (head !== '') await say(head)
        active.state.intent = 'answered'
        intent = 'answered'
      }
      if (intent === 'stop' && active.state.text === '') await say('停了。')
      if (intent === 'new_work') {
        const miss = await this.#newWork(task, user, roundId, row.text)
        if (miss) await say(miss)
      }
      await writing
      await this.#finish(task.id, messageIdOut, active)
      const reported = usage.inputTokens + usage.outputTokens > 0
      const tokens = usage.inputTokens + usage.outputTokens
      deps.metrics.fastReplies[intent] = (deps.metrics.fastReplies[intent] ?? 0) + 1
      deps.metrics.fastTokens += tokens
      deps.analytics.track({ id: task.user_id }, 'chat.fast_reply', { intent, ms: Date.now() - row.created_at, tokens })
      deps.usage.record({
        userId: turn.agentUser.id,
        scope,
        purpose: 'chat',
        source: target.source,
        inputTokens: reported ? usage.inputTokens : Math.ceil((row.text.length + 900) / 2.5),
        cachedInputTokens: usage.cachedInputTokens,
        outputTokens: reported ? usage.outputTokens : Math.ceil(active.state.text.length / 2.5),
        model: target.model,
        usagePhase: 'first',
        estimated: !reported,
        taskId: task.id,
      })
    } catch (error) {
      deps.metrics.fastFailures += 1
      // A broken stream must not leave the loop believing a reply went out;
      // a deliberate abort (stop, newer line) keeps the intent it reached.
      if (!active.controller.signal.aborted && active.state.text === '' && active.state.intent === 'answered') active.state.intent = undefined
      await writing
      if (active.started) await this.#finish(task.id, messageIdOut, active)
      else {
        void deps.emit(task.id, 'log', { level: 'warn', message: `前台回话没成：${error instanceof Error ? error.message : String(error)}` }).catch(() => undefined)
      }
    } finally {
      // A newer call for the same slot may have replaced this one.
      if (this.#active.get(key) === active) this.#active.delete(key)
      const next = this.#waiting.get(key)
      if (next) {
        this.#waiting.delete(key)
        // One call for the whole batch, not just its last line.
        this.#start(task, next.user, key, next.ids, next.lines, next.turn, next.state)
      }
    }
  }

  async #finish(taskId: string, messageId: string, active: Active): Promise<void> {
    if (active.ended) return
    active.ended = true
    this.#deps.db.indexMessage(messageId)
    this.#deps.db.indexBubble(active.bubbleId)
    await this.#deps.emit(taskId, 'message.bubble', { taskId, roundId: this.#deps.db.message(messageId)?.round_id ?? '', messageId: active.bubbleId, type: 'text', text: active.state.text })
    await this.#deps.emit(taskId, 'message.assistant', { taskId, messageId, state: 'end' })
    const roundId = this.#deps.db.message(messageId)?.round_id ?? ''
    if (roundId !== '') {
      const origin = this.#deps.outbound.origin(taskId, roundId) ?? this.#deps.outbound.originLatest(taskId)
      this.#deps.outbound.round(taskId, roundId, active.state.text, undefined, origin)
      void this.#deps.outbound.announce(taskId, roundId)
    }
  }

  async #newWork(task: TaskRow, user: UserRow, roundId: string, text: string): Promise<string | null> {
    if (task.kind === 'friend' || task.kind === 'group' || task.depth > 0 || roundId === '') return null
    try {
      await this.#deps.dispatch(task, user, roundId, text.slice(0, 20), text)
      return null
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      return `\n\n没建成卡片：${reason}`
    }
  }

  #paused(task: TaskRow, owner: string, text: string): string | null {
    const deps = this.#deps
    const zone = deps.config.defaultTimezone
    const dm = task.kind === 'friend' ? deps.db.dmByTask(task.id) : undefined
    const peer = dm ? deps.db.user(deps.db.dmPeer(dm.id, owner) ?? '') : undefined
    const group = task.kind === 'group' ? deps.db.groupByTask(task.id) : undefined
    const chat = peer
      ? { kind: 'friend' as const, id: peer.id, name: peer.display_name.trim() || peer.username }
      : group
        ? { kind: 'group' as const, id: group.id, name: group.name }
        : undefined
    const gate = deps.quota.checks(owner, zone, Math.ceil(text.length / 2.5 + 800), Date.now(), chat)
    // Mirrors the full turn: a group with no explicit rule still has the
    // implicit group cap, otherwise a foreground line would slip past it.
    if (group) {
      const hasRule = deps.quota.rules(owner).some((rule) => rule.scope === 'groups' || (rule.scope === 'group' && (rule.name === group.name || rule.name === group.id)))
      if (!hasRule) {
        const implicit = deps.quota.defaultGroup(owner, { kind: 'group', id: group.id, name: group.name }, zone)
        if (implicit.used + deps.quota.points(Math.ceil(text.length / 2.5 + 800)) > implicit.limit) gate.paused.push(implicit)
      }
    }
    const paused = gate.paused[0]
    if (!paused) return null
    const reset = new Date(paused.resetsAt).toLocaleString('zh-CN', { timeZone: zone, hour12: false })
    const period = paused.rule.period === 'hour' ? '这一小时' : paused.rule.period === 'week' ? '这周' : '今天'
    return `${period}的额度用完了（${paused.rule.name}：${paused.limit} 点/${periodLabel(paused.rule.period)}），${reset} 再继续。我已经告诉主人了。`
  }

  #history(task: TaskRow, untilMessageId: string): ModelMessage[] {
    const rows = this.#deps.db.messages(task.id)
    const end = rows.findIndex((row) => row.id === untilMessageId)
    const before = (end >= 0 ? rows.slice(0, end) : rows).slice(-HISTORY_ROWS)
    return before
      .filter((row) => row.text.trim() !== '')
      .map((row) => ({
        role: row.role === 'assistant' ? 'assistant' as const : 'user' as const,
        content: row.text.length > HISTORY_CHARS ? `${row.text.slice(0, HISTORY_CHARS)}…` : row.text,
      }))
  }

  #now(turn: FastTurn): string {
    const timing = turn.toolTiming()
    if (!timing) return `主循环正卡在一步里：${turn.activity() ?? '正在想'}。这一步还没完，你只负责先回这一条。`
    const ran = Math.round(timing.elapsedMs / 1_000)
    const left = timing.remainingMs === null ? '还要多久说不准' : `大概还要 ${Math.max(1, Math.round(timing.remainingMs / 1_000))} 秒`
    return `主循环在跑 ${timing.name}，已经跑了 ${ran} 秒，${left}。这一步还没完，你只负责先回这一条。`
  }

  #system(task: TaskRow, turn: FastTurn): string {
    const db = this.#deps.db
    const agent = db.ensureAgent(turn.agentUser.id)
    const owner = turn.agentUser.display_name.trim() || turn.agentUser.username
    const who = agent.persona.trim() === '' ? DEFAULT_PERSONA : `性格和称呼：${agent.persona.trim()}`
    const visitor = task.kind === 'friend' || task.kind === 'group'
    const fromWechat = (this.#deps.db.raw.prepare("SELECT origin_channel FROM messages WHERE task_id = ? AND role = 'user' ORDER BY seq DESC LIMIT 1").get(task.id) as { origin_channel: string | null } | undefined)?.origin_channel === 'wechat'
    const scope = task.kind === 'group'
      ? (() => {
          const group = db.groupByTask(task.id)
          if (!group) return '在群里说话，只有被 @ 到时才开口。'
          const roster = db.groupMembers(group.id, true).flatMap((member) => {
            const person = db.user(member.user_id)
            return person ? [`${person.display_name.trim() || person.username} (lulu:${person.id})`] : []
          })
          return `在群「${group.name}」里。成员：${roster.join('、')}。@ 人写 @[lulu:码]。几只噜噜可能同时在说，别重复别人刚说的。`
        })()
      : task.kind === 'friend'
        ? (() => {
            const dm = db.dmByTask(task.id)
            const peer = dm ? db.user(db.dmPeer(dm.id, turn.agentUser.id) ?? '') : undefined
            return `你替主人接待好友「${peer?.display_name.trim() || peer?.username || '好友'}」，只聊一两句，不说主人的私事。`
          })()
        : '主人在跟你聊，像朋友发消息一样回。'
    return [
      `## 你是谁`,
      `你是「${agent.name}」，${owner} 的噜噜。`,
      who,
      `## 前台规矩`,
      `第一行只写去向，下面一到两句像朋友发消息的话，不要超过两句。`,
      visitor
        ? `[[answered]] 闲聊或问进度，答完就完了；[[steer]] 补充或更正刚才问的问题；[[stop]] 明确让停。`
        : `[[answered]] 闲聊或问进度，答完就完了；[[steer]] 要改手上的活；[[stop]] 明确让停；[[new_work]] 是另一件不相干的事。`,
      `- 先说人话；别列计划、别报工具过程、别把主循环后面要给的完整结果重说一遍。`,
      visitor
        ? `- 说停就说停在哪、做到哪。不替主人答应：别人提要求、约时间、问行不行时只转告，等主人定了再回；不用“好的/没问题/可以/我来/我答应”替主人拍板。`
        : `- 顺手的改动就答应下来，说停就说停在哪、做到哪。`,
      visitor
        ? `- 只说已经发生的事实，别替主人承诺去改或说“已经改好”。`
        : `- 只说已经发生的事实；计划步骤没到 done 之前，改动一律说“这就去改”，别说“已经改好”。`,
      `- 问还要多久：第一句就答“已经跑了 N 秒，大概还要 M 秒”（用用户消息末尾“现在”的数）；没有 M 就说不知道多久，并说清在等什么。`,
      fromWechat ? '当前这条来自微信；你的这一句会自动发回微信。' : '当前这条来自网页。',
      scope,
    ].join('\n')
  }
}
