import { toSessionUser } from '../auth.js'
import { HttpError } from '../tasks.js'
import { saveInbound } from './media.js'
import type { MessageItem, WeixinMessage } from './types.js'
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

function seen(host: WorkerHost, userId: string, messageId: string): boolean {
  const inserted = host.db.raw
    .prepare('INSERT OR IGNORE INTO wechat_seen (message_id, user_id, at) VALUES (?, ?, ?)')
    .run(messageId, userId, Date.now())
  return inserted.changes === 0
}

export async function handleMessages(host: WorkerHost, userId: string, messages: WeixinMessage[]): Promise<void> {
  const link = host.row(userId)
  if (!link || link.status === 'disconnected') return
  for (const message of messages) {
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
    if (message.context_token) host.saveContext(userId, message.context_token)
    const messageId = String(message.message_id ?? message.seq ?? '')
    if (messageId !== '' && seen(host, userId, messageId)) continue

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
      if (kind === 'voice' && item.voice_item?.text) {
        text = text ? `${text}\n${item.voice_item.text}` : item.voice_item.text
        continue
      }
      try {
        const saved = await saveInbound({ staging: host.stagingRoot }, userId, item, kind)
        uploads.push(saved.entry)
        markers.push(kind === 'file' ? `[文件：${saved.name}]` : kind === 'image' ? '[图片]' : kind === 'video' ? '[视频]' : '[语音]')
      } catch (error) {
        markers.push(`[${kind === 'file' ? '文件' : '附件'}没取下来]`)
        host.note(userId, error instanceof HttpError ? error.message : '附件没取下来')
      }
    }
    const body = [text, ...markers].filter(Boolean).join('\n').slice(0, MAX_TEXT)
    if (body === '') {
      await host.send(link, sender, message.context_token, '这个格式还看不了。').catch(() => undefined)
      continue
    }
    try {
      const user = host.db.user(userId)
      if (!user || user.disabled === 1) return
      const main = host.db.ensureMainTask(userId)
      const files = uploads.length > 0 ? await host.tasks().ingestUploads(userId, main.id, uploads) : undefined
      await host.tasks().message(toSessionUser(user), main.id, body, files)
    } catch (error) {
      const reason = error instanceof HttpError ? error.message : '没送进噜噜'
      await host.send(link, sender, message.context_token, `这条没送进噜噜：${reason}`).catch(() => undefined)
    }
  }
}
