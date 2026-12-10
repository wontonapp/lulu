import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { toSessionUser } from '../auth.js'
import { HttpError } from '../tasks.js'
import { VoiceError } from '../voice/types.js'
import { saveInbound, type SavedMedia } from './media.js'
import { WechatError, type MessageItem, type WeixinMessage } from './types.js'
import type { WorkerHost } from './worker.js'

const MAX_ATTACHMENTS = 5
const MAX_TEXT = 16_000
const NOTICE_GAP_MS = 24 * 60 * 60_000

type MediaKind = 'image' | 'file' | 'video' | 'voice'

function mediaItem(item: MessageItem): MediaKind | null {
  if (item.type === 2 && item.image_item?.media) return 'image'
  if (item.type === 4 && item.file_item?.media) return 'file'
  if (item.type === 5 && item.video_item?.media) return 'video'
  if (item.type === 3 && item.voice_item?.media) return 'voice'
  return null
}

function once(host: WorkerHost, link: NonNullable<ReturnType<WorkerHost['row']>>, sender: string): boolean {
  const previous = host.db.raw.prepare('SELECT at FROM wechat_strangers WHERE sender_id = ?').get(sender) as { at: number } | undefined
  const now = Date.now()
  if (previous && now - previous.at < NOTICE_GAP_MS) return false
  host.db.raw
    .prepare('INSERT INTO wechat_strangers (sender_id, user_id, at) VALUES (?, ?, ?) ON CONFLICT(sender_id) DO UPDATE SET user_id = excluded.user_id, at = excluded.at')
    .run(sender, link.user_id, now)
  return true
}

function rollback(host: WorkerHost, userId: string, messageId: string): void {
  if (messageId === '' || !host.db.open) return
  host.db.raw.prepare('DELETE FROM wechat_seen WHERE message_id = ? AND user_id = ?').run(messageId, userId)
}

function seen(host: WorkerHost, userId: string, messageId: string): boolean {
  const inserted = host.db.raw
    .prepare('INSERT OR IGNORE INTO wechat_seen (message_id, user_id, at) VALUES (?, ?, ?)')
    .run(messageId, userId, Date.now())
  return inserted.changes === 0
}

export async function handleMessages(host: WorkerHost, userId: string, messages: WeixinMessage[], cut?: AbortSignal): Promise<boolean> {
  const link = host.row(userId)
  if (!link || link.status === 'disconnected') return true
  const deadline = (ms: number): AbortSignal => (cut ? AbortSignal.any([cut, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms))
  for (const message of messages) {
    if (cut?.aborted) return false
    const sender = message.from_user_id ?? ''
    if (message.group_id) {
      if (once(host, link, `group:${message.group_id}`)) await host.send(link, sender, message.context_token, '第一期只在单聊里回。').catch(() => undefined)
      continue
    }
    if (message.message_type !== 1) continue
    if (sender !== link.ilink_user_id) {
      if (once(host, link, sender)) await host.send(link, sender, message.context_token, '这个噜噜已经连了别人的微信。').catch(() => undefined)
      continue
    }
    const messageId = String(message.message_id ?? message.seq ?? '')
    if (messageId !== '' && seen(host, userId, messageId)) continue
    if (message.context_token) host.saveContext(userId, message.context_token)

    let text = (message.item_list ?? [])
      .filter((item) => item.type === 1)
      .map((item) => item.text_item?.text ?? '')
      .join('\n')
      .trim()
    const uploads: string[] = []
    const markers: string[] = []
    for (const item of message.item_list ?? []) {
      if (uploads.length >= MAX_ATTACHMENTS) break
      const kind = mediaItem(item)
      if (!kind) continue
      if (kind === 'voice') {
        const spoken = item.voice_item?.text?.trim() ?? ''
        const signal = deadline(45_000)
        let saved: SavedMedia | undefined
        try {
          if (spoken !== '') {
            const polished = await host.voice().polishText(userId, spoken, signal)
            text = text ? `${text}\n${polished}` : polished
            continue
          }
          saved = await saveInbound({ staging: host.stagingRoot }, userId, item, kind, { allowLoopback: host.mediaLoopback, signal })
          const relative = saved.entry.startsWith('staging/') ? saved.entry.slice('staging/'.length) : saved.entry
          const bytes = await readFile(path.join(host.stagingRoot, relative))
          const result = await host.voice().transcribeWechat(userId, bytes, signal)
          text = text ? `${text}\n${result.polished}` : result.polished
          continue
        } catch (error) {
          if (cut?.aborted) {
            rollback(host, userId, messageId)
            return false
          }
          if (spoken !== '') {
            text = text ? `${text}\n${spoken}` : spoken
            continue
          }
          if (saved) uploads.push(saved.entry)
          markers.push(saved ? '[语音]' : '[语音没取下来]')
          host.note(userId, error instanceof VoiceError || error instanceof HttpError || error instanceof WechatError ? error.message : '语音没认出来')
          continue
        }
      }
      try {
        const saved = await saveInbound({ staging: host.stagingRoot }, userId, item, kind, { allowLoopback: host.mediaLoopback, signal: cut })
        uploads.push(saved.entry)
        markers.push(kind === 'file' ? `[文件：${saved.name}]` : kind === 'image' ? '[图片]' : '[视频]')
      } catch (error) {
        if (cut?.aborted) {
          rollback(host, userId, messageId)
          return false
        }
        markers.push(`[${kind === 'file' ? '文件' : '附件'}没取下来]`)
        host.note(userId, error instanceof HttpError || error instanceof WechatError ? error.message : '附件没取下来')
      }
    }
    const body = [text, ...markers].filter(Boolean).join('\n').slice(0, MAX_TEXT)
    if (body === '') {
      await host.send(link, sender, message.context_token, '这个格式还看不了。').catch(() => undefined)
      if (cut?.aborted) return false
      continue
    }
    try {
      const user = host.db.user(userId)
      if (!user || user.disabled === 1) return true
      const main = host.db.ensureMainTask(userId)
      const files = uploads.length > 0 ? await host.tasks().ingestUploads(userId, main.id, uploads) : undefined
      await host.tasks().message(toSessionUser(user), main.id, body, files, undefined, undefined, {
        channel: 'wechat',
        accountId: link.ilink_bot_id,
        target: link.ilink_user_id,
      })
    } catch (error) {
      if (cut?.aborted) {
        rollback(host, userId, messageId)
        return false
      }
      const reason = error instanceof HttpError ? error.message : '没送进噜噜'
      await host.send(link, sender, message.context_token, `这条没送进噜噜：${reason}`).catch(() => undefined)
    }
  }
  return true
}
