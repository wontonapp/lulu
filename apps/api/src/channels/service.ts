import { readFile } from 'node:fs/promises'

import type { DeliveryRow } from '../outbound/store.js'
import { ChannelBindings } from './bindings.js'
import { saveInbound } from './media.js'
import {
  CHANNELS,
  ChannelError,
  type BoundTarget,
  type ChannelDeps,
  type ChannelName,
  type ChannelState,
  type ChannelTransport,
  type DeliveryInput,
  type InboundMessage,
  type InboundResource,
  type SendPayload,
} from './types.js'

const MAX_TEXT = 16_000
const MAX_ATTACHMENTS = 5
const SEEN_DAYS = 7

export interface ChannelView {
  channel: ChannelName
  configured: boolean
  state: ChannelState
  error: string | null
  bound: { externalUserId: string; boundAt: number } | null
  code: { code: string; expiresAt: number } | null
}

interface Status {
  state: ChannelState
  error: string | null
}

const GUIDANCE = '先在噜噜网页「连接」里点绑定，拿一个 6 位码发给我。'

function kindOf(resource: InboundResource): string {
  if (resource.kind === 'image') return '图片'
  if (resource.kind === 'voice') return '语音'
  if (resource.kind === 'video') return '视频'
  return resource.name ? `文件：${resource.name}` : '文件'
}

export class ChannelHub {
  readonly #deps: ChannelDeps
  readonly #bindings: ChannelBindings
  readonly #states = new Map<ChannelName, Status>()
  #stopped = false
  #starting = new Set<ChannelName>()

  constructor(deps: ChannelDeps) {
    this.#deps = deps
    this.#bindings = new ChannelBindings(deps.db)
  }

  setLog(log: ChannelDeps['log']): void {
    this.#deps.log = log
  }

  configureTransports(transports: Partial<Record<ChannelName, ChannelTransport>>): void {
    this.#deps.transports = transports
    for (const channel of CHANNELS) this.#states.set(channel, { state: transports[channel] ? 'connecting' : 'unconfigured', error: null })
  }

  async start(): Promise<void> {
    this.#deps.db.raw.prepare('DELETE FROM channel_seen WHERE at < ?').run(Date.now() - SEEN_DAYS * 86_400_000)
    await Promise.all(CHANNELS.map((channel) => this.#start(channel)))
  }

  async #start(channel: ChannelName): Promise<void> {
    const transport = this.#deps.transports[channel]
    if (!transport || this.#starting.has(channel)) return
    this.#starting.add(channel)
    this.#set(channel, 'connecting', null)
    try {
      await transport.start()
    } catch (error) {
      this.#fail(channel, error)
    } finally {
      this.#starting.delete(channel)
    }
  }

  async stop(): Promise<void> {
    this.#stopped = true
    await Promise.all(CHANNELS.map((channel) => this.#deps.transports[channel]?.stop().catch(() => undefined)))
  }

  async reconnect(channel: ChannelName): Promise<void> {
    const transport = this.#deps.transports[channel]
    if (!transport) throw new ChannelError('unconfigured', '管理员还没开通')
    const state = this.#states.get(channel)?.state
    if (state !== 'kicked' && state !== 'error' && state !== 'credentials' && state !== 'quota') throw new ChannelError('conflict', '连接正常，不用重连')
    transport.disconnect()
    await this.#start(channel)
  }

  status(userId: string): ChannelView[] {
    return CHANNELS.map((channel) => {
      const status = this.#states.get(channel) ?? { state: this.#deps.transports[channel] ? 'connecting' : 'unconfigured', error: null }
      const binding = this.#bindings.byUser(userId, channel)
      const code = this.#bindings.liveCode(userId, channel)
      return {
        channel,
        configured: this.#deps.transports[channel] !== undefined,
        state: status.state,
        error: status.error,
        bound: binding ? { externalUserId: binding.external_user_id, boundAt: binding.bound_at } : null,
        code: code ? { code: code.code, expiresAt: code.expires_at } : null,
      }
    })
  }

  async createCode(userId: string, channel: ChannelName): Promise<{ code: string; expiresAt: number }> {
    if (!this.#deps.transports[channel]) throw new ChannelError('unconfigured', '管理员还没开通')
    const row = this.#bindings.issue(userId, channel)
    this.#deps.changed?.(channel, userId)
    return { code: row.code, expiresAt: row.expires_at }
  }

  unbind(userId: string, channel: ChannelName): void {
    if (!this.#bindings.unbind(userId, channel)) throw new ChannelError('not_bound', '本来就没绑')
    this.#deps.changed?.(channel, userId)
  }

  target(userId: string, channel: ChannelName): BoundTarget | undefined {
    const binding = this.#bindings.byUser(userId, channel)
    return binding ? { externalUserId: binding.external_user_id, chatId: binding.dm_chat_id } : undefined
  }

  async deliver(row: DeliveryRow): Promise<undefined> {
    const channel = row.channel as ChannelName
    if (this.target(row.user_id, channel)?.externalUserId !== row.target) throw new ChannelError('not_bound', '账号已换绑')
    if (row.payload.kind === 'text') {
      await this.send(row.user_id, channel, { kind: 'text', text: row.payload.text })
    } else {
      let bytes: Buffer
      try {
        bytes = await readFile(row.payload.path)
      } catch {
        throw new ChannelError('invalid_input', '附件快照已失效，重新发送')
      }
      await this.send(row.user_id, channel, { kind: row.payload.kind, bytes, name: row.payload.name })
    }
  }

  async send(userId: string, channel: ChannelName, payload: SendPayload): Promise<void> {
    const transport = this.#deps.transports[channel]
    if (!transport) throw new ChannelError('unconfigured', '管理员还没开通')
    if (this.#states.get(channel)?.state !== 'connected') throw new ChannelError('connect_failed', '连接还没好')
    const binding = this.#bindings.byUser(userId, channel)
    if (!binding) throw new ChannelError('not_bound', '还没绑定')
    const target: BoundTarget = { externalUserId: binding.external_user_id, chatId: binding.dm_chat_id }
    try {
      await transport.send(target, payload)
    } catch (error) {
      const failure = this.#classify(error)
      if (failure.kind === 'quota' || failure.kind === 'credentials' || failure.kind === 'kicked') this.#set(channel, failure.kind, failure.message)
      throw failure
    }
  }

  /** Called by a transport for every accepted platform message, before any download. */
  receive(channel: ChannelName, message: InboundMessage): void {
    if (this.#stopped) return
    const transport = this.#deps.transports[channel]
    if (!transport || !this.#bindings.claim(channel, message.messageId)) return
    void this.#accept(channel, message).catch((error: unknown) => {
      const failure = this.#classify(error)
      this.#deps.log?.warn({ channel, messageId: message.messageId, error: failure.message }, 'channel message failed')
      void transport.reply(message.reply, `这条没处理好：${failure.message}`).catch(() => undefined)
    })
  }

  async #accept(channel: ChannelName, message: InboundMessage): Promise<void> {
    const transport = this.#deps.transports[channel]!
    const binding = this.#bindings.binding(channel, this.#deps.appKey[channel], message.externalUserId)
    const text = message.text.trim().slice(0, MAX_TEXT)

    if (!binding) {
      const code = /^(?:绑定)?([A-Z0-9]{6})$/.exec(text.replace(/[\s-]+/g, '').toUpperCase())?.[1]
      if (code) {
        const result = this.#bindings.bind(channel, this.#deps.appKey[channel], message.externalUserId, message.chatId, code)
        if (result.status === 'taken') {
          await transport.reply(message.reply, '这个账号或噜噜已经绑过别的了，先到噜噜网页「连接」解绑，再来发码。')
          return
        }
        if (result.status === 'locked') {
          await transport.reply(message.reply, '试的次数太多了，过 10 分钟再发。')
          return
        }
        if (result.status === 'invalid') {
          await transport.reply(message.reply, '绑定码不对或过期了，回噜噜网页重新拿一个。')
          return
        }
        this.#deps.changed?.(channel, result.userId)
        await transport.reply(message.reply, '绑定好了，现在可以直接在这里和噜噜说话。')
        return
      }
      await transport.reply(message.reply, GUIDANCE)
      return
    }

    const user = this.#deps.db.user(binding.user_id)
    if (!user || user.disabled === 1) {
      await transport.reply(message.reply, '这个噜噜账号停用了。')
      return
    }

    if (text === '' && message.resources.length === 0) {
      await transport.reply(message.reply, '这个格式还看不了。')
      return
    }

    await transport.ack(message.reply).catch(() => undefined)

    const files: string[] = []
    const markers: string[] = []
    const failures: string[] = []
    for (const resource of message.resources.slice(0, MAX_ATTACHMENTS)) {
      try {
        const answer = await transport.download(message.messageId, resource)
        const named = answer.name ? { ...resource, name: answer.name } : resource
        const saved = await saveInbound(this.#deps.stagingRoot, binding.user_id, channel, named, answer.bytes)
        files.push(saved.entry)
        markers.push(`[${kindOf(named)}]`)
      } catch (error) {
        const reason = error instanceof ChannelError ? error.message : '没取下来'
        failures.push(`${kindOf(resource)}${reason}`)
        markers.push(`[${kindOf(resource)}没取下来]`)
      }
    }

    const body = [text, ...markers].filter(Boolean).join('\n').slice(0, MAX_TEXT)
    if (body === '') {
      await transport.reply(message.reply, '这个格式还看不了。')
      return
    }
    if (failures.length > 0) await transport.reply(message.reply, failures.join('；'))
    const input: DeliveryInput = {
      userId: binding.user_id,
      channel,
      externalUserId: message.externalUserId,
      text: body,
      attachments: files,
      messageId: message.messageId,
    }
    await this.#deps.deliver(input)
  }

  #set(channel: ChannelName, state: ChannelState, error: string | null): void {
    this.#states.set(channel, { state, error })
    this.#deps.changed?.(channel)
  }

  #fail(channel: ChannelName, error: unknown): void {
    const failure = this.#classify(error)
    const state: ChannelState = failure.kind === 'credentials' ? 'credentials' : failure.kind === 'quota' ? 'quota' : failure.kind === 'kicked' ? 'kicked' : 'error'
    this.#set(channel, state, failure.message)
    this.#deps.log?.warn({ channel, kind: failure.kind, error: failure.message }, 'channel unavailable')
  }

  #classify(error: unknown): ChannelError {
    if (error instanceof ChannelError) return error
    const failure = error as { message?: string; errcode?: number; errmsg?: string }
    const message = failure?.errmsg ?? failure?.message ?? String(error)
    const code = Number(failure?.errcode ?? 0)
    if (code === 45009 || /限流|rate limit|too many/i.test(message)) return new ChannelError('rate_limited', '平台限流了，过一会儿再发')
    if (code === 40001 || code === 40013 || code === 42001 || /unauthori[sz]ed|invalid.*(secret|credential)|鉴权|auth/i.test(message)) return new ChannelError('credentials', '凭据不对')
    if (/license|quota|额度|次数.*用完|api.*count/i.test(message)) return new ChannelError('quota', '平台额度用完了')
    if (/new connection|被.*顶|顶掉/i.test(message)) return new ChannelError('kicked', '被别处顶掉了')
    return new ChannelError('upstream', message || '平台出错了', error)
  }

  stateOf(channel: ChannelName): ChannelState {
    return this.#states.get(channel)?.state ?? 'unconfigured'
  }

  setState(channel: ChannelName, state: ChannelState, error: string | null): void {
    this.#set(channel, state, error)
  }
}
