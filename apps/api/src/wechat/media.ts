import { createDecipheriv, randomUUID } from 'node:crypto'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { safeFilename } from '@atelier/storage'

import { DEFAULT_CDN_BASE } from './api.js'
import type { MessageItem } from './types.js'
import { WechatError } from './types.js'

const MAX_BYTES = 25 * 1024 * 1024
const TIMEOUT_MS = 60_000

export interface SavedMedia {
  entry: string
  name: string
}

function keyOf(item: { media?: { aes_key?: string } }, aeskey?: string): Buffer | undefined {
  if (aeskey && /^[0-9a-f]{32}$/i.test(aeskey)) return Buffer.from(aeskey, 'hex')
  if (!item.media?.aes_key) return undefined
  const raw = Buffer.from(item.media.aes_key, 'base64')
  if (raw.length === 16) return raw
  const text = raw.toString('latin1')
  if (raw.length === 32 && /^[0-9a-f]{32}$/i.test(text)) return Buffer.from(text, 'hex')
  return undefined
}

function decrypt(bytes: Buffer, key: Buffer): Buffer {
  try {
    const decipher = createDecipheriv('aes-128-ecb', key, null)
    return Buffer.concat([decipher.update(bytes), decipher.final()])
  } catch {
    throw new WechatError('upstream_error', '微信文件解不开', 502)
  }
}

async function download(url: string): Promise<Buffer> {
  let response: Response
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch {
    throw new WechatError('connect_failed', '微信文件没下载下来', 502)
  }
  if (!response.ok) throw new WechatError('upstream_error', `微信文件下载返回 ${response.status}`, 502)
  const declared = Number(response.headers.get('content-length') ?? 0)
  if (declared > MAX_BYTES) throw new WechatError('invalid_input', '文件超过 25 MB')
  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.length > MAX_BYTES) throw new WechatError('invalid_input', '文件超过 25 MB')
  return bytes
}

function urlOf(item: MessageItem, kind: 'image' | 'file' | 'video' | 'voice'): string {
  const media = kind === 'image' ? item.image_item?.media : kind === 'file' ? item.file_item?.media : kind === 'video' ? item.video_item?.media : item.voice_item?.media
  if (!media) throw new WechatError('upstream_error', '微信消息里没有文件地址', 502)
  if (media.full_url) return media.full_url
  if (!media.encrypt_query_param) throw new WechatError('upstream_error', '微信消息里没有下载参数', 502)
  return `${DEFAULT_CDN_BASE}/download?encrypted_query_param=${encodeURIComponent(media.encrypt_query_param)}`
}

function pick(item: MessageItem, kind: 'image' | 'file' | 'video' | 'voice'): { name: string; key?: Buffer } {
  const stamp = randomUUID()
  if (kind === 'image') return { name: `wechat-${stamp}.jpg`, key: keyOf(item.image_item ?? {}, item.image_item?.aeskey) }
  if (kind === 'video') return { name: `wechat-${stamp}.mp4`, key: keyOf(item.video_item ?? {}) }
  if (kind === 'voice') return { name: `wechat-${stamp}.silk`, key: keyOf(item.voice_item ?? {}) }
  const given = item.file_item?.file_name ? safeFilename(item.file_item.file_name).slice(-80) : ''
  return { name: given ? `wechat-${stamp}-${given}` : `wechat-${stamp}.bin`, key: keyOf(item.file_item ?? {}) }
}

/** Downloads one inbound item into `staging/<user>/<token>/`. */
export async function saveInbound(
  roots: { staging: string },
  userId: string,
  item: MessageItem,
  kind: 'image' | 'file' | 'video' | 'voice',
): Promise<SavedMedia> {
  const amount = item.file_item?.len ? Number(item.file_item.len) : 0
  if (amount > MAX_BYTES) throw new WechatError('invalid_input', '文件超过 25 MB')
  const bytes = await download(urlOf(item, kind))
  const { name, key } = pick(item, kind)
  if (kind !== 'image' && !key) throw new WechatError('upstream_error', '微信文件缺少解密密钥', 502)
  const plain = key ? decrypt(bytes, key) : bytes
  if (plain.length > MAX_BYTES) throw new WechatError('invalid_input', '文件超过 25 MB')
  const token = randomUUID()
  const dir = path.join(roots.staging, userId, token)
  await mkdir(dir, { recursive: true, mode: 0o777 })
  await chmod(dir, 0o777)
  const target = path.join(dir, name)
  await writeFile(target, plain, { mode: 0o666 })
  await chmod(target, 0o666)
  return { entry: `staging/${userId}/${token}/${name}`, name }
}
